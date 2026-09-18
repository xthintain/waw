/**
 * Markdown normalization must be LIVE, and the switch must be real.
 *
 * This covers the second half of the bug the shell switch had, and it is subtler
 * because the wrong code looked right: the stage was inserted under
 * `if (modules.isEnabled('markdown'))`, and at that moment the registry is still
 * EMPTY — the module set arrives later, when `bootstrap` hands the manager's
 * registry over and the feed adopts it.
 *
 * So the condition was false every time and the stage was NEVER installed:
 * markdown normalization was silently off for the whole module-system path. Every
 * existing test passed `modules` in directly, which is the one boot order where
 * the condition happens to hold — so the tests agreed with the code and both
 * disagreed with production.
 *
 * These tests build the composition the way the FEED does (no `modules`), boot
 * the way the APP does, and then adopt — the real order, where the old code
 * failed.
 */
import { describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import { bootstrap } from '../src/core/bootstrap.js'
import { staticModuleFallback } from '../src/core/modules/builtin.js'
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
  return c
}

/** Push one text block through the chain, as the runner does per stream item. */
function runText(c: Awaited<ReturnType<typeof production>>, text: string): string {
  const chain = c.chains().itemToBlock
  if (!chain) throw new Error('no itemToBlock chain')
  const out = chain.run({ type: 'text', text } as never) as { text?: string } | null
  return out?.text ?? ''
}

describe('the markdown switch is live in the production boot order', () => {
  it('installs the stage even though the registry was empty at build time', async () => {
    const c = await production()
    expect(c.chains().itemToBlock?.ids()).toContain('markdown.normalize')
  })

  it('NORMALIZES while the module is on', async () => {
    const c = await production()
    // The exact rewrite is `normalizeAssistantMarkdown`'s business; what matters
    // here is that it RAN at all — which in the production boot order it did not.
    expect(runText(c, LOOSE)).toBe(TIGHT)
  })

  it('passes raw text through once the module is off, WITHOUT a rebuild', async () => {
    // The switch read inside the stage, not at insert time — which is also why
    // the stage is installed unconditionally: a chain stage is added once and has
    // no removal path here, so a conditional insert could only ever be a
    // boot-time decision, and a mid-session flip would do nothing.
    const c = await production()
    c.modules.setEnabled('markdown', false)
    expect(runText(c, LOOSE)).toBe(LOOSE)
  })

  it('normalizes again when the module comes back on', async () => {
    // Reversible, like the shell switch: the same read-inside-the-stage rule.
    const c = await production()
    c.modules.setEnabled('markdown', false)
    expect(runText(c, LOOSE)).toBe(LOOSE)
    c.modules.setEnabled('markdown', true)
    expect(runText(c, LOOSE)).toBe(TIGHT)
  })

  it('leaves thinking alone — the model reasoning with itself is not rewritten', async () => {
    // The stage's own guard, pinned here because it is the one case where
    // normalizing would make the transcript lie about what the model thought.
    const c = await production()
    const chain = c.chains().itemToBlock
    if (!chain) throw new Error('no chain')
    const out = chain.run({ type: 'thinking', text: LOOSE } as never) as { text?: string } | null
    expect(out?.text).toBe(LOOSE)
  })
})
