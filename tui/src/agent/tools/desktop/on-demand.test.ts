/**
 * The desktop on-demand packs, end to end through the SAME two tools the
 * external catalogue uses.
 *
 * What matters: a pack tool is invisible and uncallable until search+load, the
 * load result carries the schema (that is what the model needs), and after that
 * the tool is indistinguishable from a core one for the rest of the session.
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../../../config/index.js'
import { WawTools, resolveWawToolsBinary } from '../../../host/native-tools/waw-tools.js'
import { createComposition } from '../../composition.js'
import type { CallToolResult, ToolContext } from '../../types.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

async function setup(): Promise<{
  c: ReturnType<typeof createComposition>
  ctx: ToolContext
}> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-on-demand-'))
  const cfg = { ...loadConfig(), workspaceRoot: dir, configDir: join(dir, '.waw') }
  const c = createComposition(cfg, {
    mode: 'desktop',
    ...(nativeTools ? { nativeTools } : {}),
  })
  return {
    c,
    ctx: { requestId: 'test', signal: new AbortController().signal, workspaceRoot: dir },
  }
}

describe('desktop on-demand packs', () => {
  it('leaves pack tools out of tools[] while the core loop stays', async () => {
    const { c } = await setup()
    const names = c.toolsOpenAi().map((t) => t.function.name)
    expect(names).toEqual(
      expect.arrayContaining(['shell::exec', 'fs::read_file', 'tool::search', 'tool::load']),
    )
    expect(names).not.toContain('misc::calc')
    expect(names).not.toContain('spec::new')
    expect(names).not.toContain('workflow::run')
    expect(names).not.toContain('bdy::ls')
    // Memory is core: the prompt tells the model to record preferences and
    // lessons, so those calls cannot need a discovery round first.
    expect(names).toContain('mem::read_graph')
    expect(names).toContain('mem::create_entities')
    expect(names).toContain('mem::add_observations')
    // Conversation-context search is core too: the playbooks name it directly,
    // and "what did an earlier session decide" is a first-round question.
    expect(names).toContain('session::search_context')
    // A guard against the surface quietly growing back to the whole catalogue.
    // The design tree contributes 10 small schemas; its rule names them and its
    // confirmation flow spans turns, so they cannot wait behind tool::load.
    expect(names.length).toBeLessThan(56)
    c.bundled.dispose()
  })

  it('offers conversation-context search without a load round', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call('session::search_context', { query: 'anything' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(json(res).count).toBe(0)
    c.bundled.dispose()
  })

  it('refuses a pack tool before load, in the same words as an external one', async () => {
    const { c, ctx } = await setup()
    const res = await c.executor.call('misc::calc', { a: 2, op: 'mul', b: 3 }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('tool not loaded: misc::calc')
    expect(text(res)).toContain('tool::search')
    c.bundled.dispose()
  })

  it('finds it by search, loads the schema, then calls it like a core tool', async () => {
    const { c, ctx } = await setup()
    const found = json(await c.executor.call('tool::search', { q: '四则运算' }, ctx))
    const hits = found.hits as Array<{ name: string; source: string }>
    expect(hits).toContainEqual(expect.objectContaining({ name: 'misc::calc', source: 'builtin' }))

    const load = json(await c.executor.call('tool::load', { names: ['misc::calc'] }, ctx))
    const loaded = load.loaded as Array<{
      name: string
      inputSchema: unknown
      serverName: string
      usage?: string
    }>
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.name).toBe('misc::calc')
    expect(loaded[0]?.serverName).toBe('builtin')
    expect(loaded[0]?.inputSchema).toMatchObject({ properties: { a: { type: 'number' } } })
    // The load result is the model's manual for the tool: it must include the
    // "when to use it" half, which tools[] alone used not to carry.
    expect(loaded[0]?.usage).toContain('不要在正文手算')
    expect(load.advertisedNow).toEqual(['misc::calc'])

    // The next request advertises it, and the call now runs.
    const wire = c.toolsOpenAi().find((t) => t.function.name === 'misc::calc')
    expect(wire?.function.description).toContain('用法：')
    expect(wire?.function.description).toContain('不要在正文手算')
    if (binary) {
      expect(text(await c.executor.call('misc::calc', { a: 2, op: 'mul', b: 3 }, ctx))).toBe('6')
    }
    c.bundled.dispose()
  })

  it('tells the model that a core tool needs no load, and that unknown names are unknown', async () => {
    const { c, ctx } = await setup()
    const core = json(
      await c.executor.call('tool::load', { names: ['shell::exec', 'not::a-tool'] }, ctx),
    )
    expect(core.loaded).toEqual([])
    const skipped = core.skipped as Array<{ name: string; reason: string }>
    expect(skipped.find((s) => s.name === 'shell::exec')?.reason).toContain('already available')
    expect(skipped.find((s) => s.name === 'not::a-tool')?.reason).toContain('not found')
    c.bundled.dispose()
  })

  it('does not offer or load a pack whose module is switched off', async () => {
    const { c, ctx } = await setup()
    expect(c.modules.setEnabled('memory', false)).toEqual({ ok: true })

    const found = json(await c.executor.call('tool::search', { q: 'mem::' }, ctx))
    const names = (found.hits as Array<{ name: string }>).map((h) => h.name)
    expect(names.some((n) => n.startsWith('mem::'))).toBe(false)

    const load = json(await c.executor.call('tool::load', { names: ['mem::read_graph'] }, ctx))
    expect(load.loaded).toEqual([])
    expect((load.skipped as Array<{ reason: string }>)[0]?.reason).toContain('switched off')
    c.bundled.dispose()
  })

  it('lets a subagent inherit what the parent already loaded', async () => {
    const { c, ctx } = await setup()
    await c.executor.call('tool::load', { names: ['misc::calc'] }, ctx)
    // The nested surface is built inside cmd::subagent; its tool list is not
    // exposed, so assert the shared admission list the composition copies from.
    expect(c.surface.admittedNames()).toContain('misc::calc')
    c.bundled.dispose()
  })
})
