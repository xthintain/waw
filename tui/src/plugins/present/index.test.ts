/**
 * `present` as a bundled mechanism.
 *
 * Two properties are worth holding: the tool exists only where a gallery could
 * (desktop), and a desktop build that has no surface SAYS so instead of faking a
 * selection. The same module switch that hides any other mechanism hides this one.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../config/index.js'
import { createComposition } from '../../agent/composition.js'
import type { BundledPresentRequest } from '../../plugin/bundled.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'

async function setup(present?: (r: BundledPresentRequest) => Promise<unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'waw-present-'))
  const cfgDir = join(dir, '.waw')
  await mkdir(cfgDir, { recursive: true })
  const cfg = { ...loadConfig(), workspaceRoot: dir, configDir: cfgDir }
  const c = createComposition(cfg, {
    mode: 'desktop',
    ...(present ? { present: (r) => present(r) } : {}),
  })
  const ctx: ToolContext = {
    requestId: 'test',
    signal: new AbortController().signal,
    workspaceRoot: dir,
  }
  return { c, ctx }
}

function json(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  return JSON.parse(first && first.type === 'text' ? first.text : '{}') as Record<string, unknown>
}

describe('present as a bundled plugin', () => {
  it('is desktop-only', () => {
    const c = createComposition(loadConfig(), { mode: 'cli' })
    expect(c.registry.get('ui::present')).toBeUndefined()
    expect(c.modules.has('present')).toBe(false)
  })

  it('owns the tool it registers', async () => {
    const { c } = await setup()
    expect(c.modules.ownerOfTool('ui::present')).toBe('present')
    expect(c.toolsOpenAi().map((t) => t.function.name)).toContain('ui::present')
  })

  it('refuses honestly when the shell has no gallery surface', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call('ui::present', { items: [{ kind: 'text', text: 'a' }] }, ctx)
    expect(res.isError).toBe(true)
    const body = json(res)
    expect(body.presented).toBe(false)
    expect(body.error).toBe('no gallery HITL surface')
    expect(body.itemCount).toBe(1)
  })

  it('returns the surface’s answer verbatim', async () => {
    let received: BundledPresentRequest | undefined
    const { c, ctx } = await setup(async (r) => {
      received = r
      return { action: 'select', selected: ['i1'], comment: 'this one' }
    })
    // A path item must be a real workspace file (web fails the call otherwise).
    await writeFile(join(ctx.workspaceRoot, 'a.png'), 'png')
    const res = await c.executor.call(
      'ui::present',
      {
        prompt: 'pick',
        mode: 'pick_one',
        items: [{ id: 'i1', kind: 'image', path: 'a.png' }],
      },
      ctx,
    )
    expect(res.isError).toBeFalsy()
    expect(json(res)).toEqual({ action: 'select', selected: ['i1'], comment: 'this one' })
    expect(received?.items).toEqual([{ id: 'i1', kind: 'image', path: 'a.png', filename: 'a.png' }])
    expect(received?.mode).toBe('pick_one')
  })

  it('fails the call for the same reasons web does', async () => {
    let seen: BundledPresentRequest | undefined
    const { c, ctx } = await setup(async (r) => {
      seen = r
      return { action: 'select', selected: [] }
    })
    const call = (args: Record<string, unknown>): Promise<CallToolResult> =>
      c.executor.call('ui::present', args, ctx)
    // count cap
    const many = Array.from({ length: 19 }, (_, i) => ({ kind: 'text', text: `t${i}` }))
    expect((await call({ items: many })).isError).toBe(true)
    // https-only url
    expect((await call({ items: [{ kind: 'image', url: 'http://x/y.png' }] })).isError).toBe(true)
    // dataUrl mime whitelist
    expect(
      (await call({ items: [{ kind: 'image', dataUrl: 'data:text/html;base64,PGI+' }] })).isError,
    ).toBe(true)
    // escaping / missing file
    expect((await call({ items: [{ kind: 'image', path: '../x.png' }] })).isError).toBe(true)
    // duplicate ids get web's _n suffix instead of colliding
    const dup = await call({
      items: [
        { id: 'a', kind: 'text', text: '1' },
        { id: 'a', kind: 'text', text: '2' },
      ],
    })
    expect(dup.isError).toBeFalsy()
    expect(seen?.items.map((i) => i.id)).toEqual(['a', 'a_2'])
  })

  it('still requires items', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call('ui::present', { items: [] }, ctx)
    expect(res.isError).toBe(true)
  })

  it('disappears from the offered surface when switched off', async () => {
    const { c } = await setup()
    expect(c.modules.setEnabled('present', false)).toEqual({ ok: true })
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('ui::present')
  })
})
