/**
 * Markdown normalization: WHERE it runs, and that the switch is real.
 *
 * This file has been rewritten once, and the reason is worth keeping. It used to
 * assert that `normalizeAssistantMarkdown` was a chain stage in `itemToBlock`, and
 * that assertion was TRUE — the code did that. The bug was that the stage was the
 * wrong place: the items flowing through that chain are stream DELTAS, and the
 * transform is a WHOLE-DOCUMENT one (`fixInlineMarkdownLayout` merges and splits
 * lines against each other, then `trimEnd()`s). Applied per delta it treats every
 * fragment as a complete answer and eats the newlines lying on fragment
 * boundaries.
 *
 * Measured against a live endpoint, the same answer came out:
 *   raw concatenation ............. 10 lines   (correct)
 *   per-delta normalization ....... 4 lines    (what the TUI drew)
 *   whole-text normalization ...... 10 lines   (identical to raw)
 *
 * So the contract is: the CHAIN passes text through untouched, and the VIEWPORT
 * normalizes once, on the whole block, through `bodyText` — gated by the markdown
 * connector so the `/modules` switch still means something. These tests pin both
 * halves, in the production boot order.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import { bootstrap } from '../src/core/bootstrap.js'
import { staticModuleFallback } from '../src/core/modules/builtin.js'
import { bodyText, resetBodyNormalizer, setBodyNormalizer } from '../src/stream/body-text.js'
import { normalizeAssistantMarkdown } from '../src/lib/normalize-markdown.js'
import { ModuleRegistry } from '../src/core/registry.js'
import type { AppConfig } from '../src/config/index.js'

const cfg: AppConfig = {
  stub: true,
  workspaceRoot: process.cwd(),
  configDir: 'D:/cfg',
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: [] },
  toolBlacklist: [],
  plugins: { storePath: '/tmp/p.json', autoLoad: [], servers: [] },
}

/**
 * Text normalization visibly rewrites: three blank lines collapse to one.
 *
 * Chosen by MEASURING the function rather than assuming it — a markdown table
 * turns out to be a fixed point (`| - |` survives unchanged), so the first
 * version of this test asserted `not.toBe(...)` against an input the normalizer
 * leaves alone. It failed for the right reason: the assertion was about the
 * wrong thing.
 */
const LOOSE = 'a\n\n\n\nb'
const TIGHT = 'a\n\nb'

/**
 * Deltas cut exactly where a real provider cuts them: mid-list, after a blank
 * line, and with the newline trailing the fragment.
 *
 * Every one of these used to come out different under the per-delta stage —
 * `'\n- 第一项'` lost its leading newline, `'- 第二项\n\n'` its trailing blanks —
 * which fused four list rows into one. The assertion below is byte equality with
 * the raw concatenation, so it does not depend on which rule ate which newline:
 * the chain must not change the text AT ALL.
 */
const DELTAS = ['## 标题\n', '- 第一项\n', '- 第二项\n\n', '正文与 mixedAscii 混排\n', '结尾\n']

/** The composition as the feed builds it — with NO module set — then booted and adopted. */
async function production() {
  const c = createComposition(cfg)
  const boot = await bootstrap({
    loadManager: async () => undefined,
    registerFallback: (r: ModuleRegistry) =>
      staticModuleFallback(r, {
        llm: null,
        registry: c.registry,
        surface: c.surface,
        executor: c.executor,
        compaction: null,
        markdown: null,
        extern: null,
        hitl: null,
        shell: null,
        prompt: null,
        session: null,
      } as never),
  })
  c.modules.adopt(boot.registry)
  // What `app.tsx` does the moment the registry in force exists. This is the whole
  // seam: one push of a closure that asks the registry per call.
  const md = c.connectors.markdown.normalize
  setBodyNormalizer(md)
  return c
}

/** Push one stream item through the chain, as the runner does per delta. */
function runItem(
  c: Awaited<ReturnType<typeof production>>,
  item: unknown,
): { text?: string } | null {
  const chain = c.chains().itemToBlock
  if (!chain) throw new Error('no itemToBlock chain')
  return chain.run(item as never) as { text?: string } | null
}

afterEach(resetBodyNormalizer)

describe('the chain does not normalize — it carries deltas', () => {
  it('passes every delta through byte-for-byte, so newlines survive assembly', async () => {
    const c = await production()
    const got = DELTAS.map((d) => runItem(c, { type: 'text', text: d })?.text ?? '').join('')
    expect(got).toBe(DELTAS.join(''))
    // And the point of caring: the fusion this replaced. Under whole-text
    // normalization the assembled answer keeps every row; per-delta it did not.
    expect(got.split('\n').length).toBeGreaterThan(4)
  })

  it('has no markdown stage at all — the pipeline is the default one', async () => {
    const c = await production()
    expect(c.chains().itemToBlock?.ids()).not.toContain('markdown.normalize')
  })

  it('documents WHY: the transform is not delta-safe', () => {
    // The mechanism, pinned so nobody re-derives it as a good idea. If these ever
    // become fixed points, the per-delta placement would be harmless — and this
    // test failing is the signal that the reasoning above can be revisited.
    expect(normalizeAssistantMarkdown('\n- 第一项')).not.toBe('\n- 第一项')
    expect(normalizeAssistantMarkdown('- 第二项\n\n')).not.toBe('- 第二项\n\n')
  })
})

describe('the viewport normalizes once, gated by the module', () => {
  it('normalizes the WHOLE text while the module is on', async () => {
    await production()
    expect(bodyText(LOOSE)).toBe(TIGHT)
    // The property that matters, and the one the bug violated: every source row
    // survives as ITS OWN line. A count comparison is not enough — the old bug
    // kept a line count at the END while fusing the rows inside it.
    const lines = bodyText(DELTAS.join('')).split('\n')
    for (const row of ['## 标题', '- 第一项', '- 第二项', '正文与 mixedAscii 混排', '结尾']) {
      expect(lines).toContain(row)
    }
  })

  it('is the identity once the module is off, with no rebuild', async () => {
    const c = await production()
    expect(c.connectors.markdown.enabled()).toBe(true)
    c.modules.setEnabled('markdown', false)
    expect(c.connectors.markdown.enabled()).toBe(false)
    // The closure was pushed ONCE at boot; it asks the registry per call, which is
    // what makes a mid-session flip take effect on the next frame.
    expect(bodyText(LOOSE)).toBe(LOOSE)
  })

  it('normalizes again when the module comes back on', async () => {
    const c = await production()
    c.modules.setEnabled('markdown', false)
    expect(bodyText(LOOSE)).toBe(LOOSE)
    c.modules.setEnabled('markdown', true)
    expect(bodyText(LOOSE)).toBe(TIGHT)
  })

  it('defaults to normalizing when no connector was ever pushed', () => {
    // A session with no module system: an absent declaration is not a decision —
    // the same rule `createConnectors` states for `live()`.
    resetBodyNormalizer()
    expect(bodyText(LOOSE)).toBe(TIGHT)
  })
})
