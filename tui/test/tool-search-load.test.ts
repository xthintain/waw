/**
 * `tool::search` and `tool::load` — the two BUILT-IN tools that reach external ones.
 *
 * They are built-in on purpose: if reaching an external tool required an
 * external tool, nothing could ever be reached. They are also the ONLY built-in
 * code that knows the plugin ecosystem exists, which is what keeps the two
 * catalogues from growing into each other.
 *
 * The split is a context budget, not ceremony. `search` is cheap and returns
 * briefs; `load` is deliberate and returns full schemas. A tool that skipped the
 * split would either flood the context on every search or never be findable.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  createToolSearchHandler,
  createToolLoadHandler,
  TOOL_SEARCH_NAME,
  TOOL_LOAD_NAME,
} from '../src/agent/tools/tool-search-load.js'
import type { ToolContext } from '../src/agent/types.js'
import type { PluginHub } from '../src/plugin-hub/hub.js'

const ctx = (): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/w',
})

/** A hub stand-in — these tools must work against the hub's FACE only. */
function fakeHub(over: Record<string, unknown> = {}) {
  return {
    search: vi.fn(() => [
      { name: 'read_file', brief: 'Read a file', serverId: 'fs', serverName: 'filesystem' },
    ]),
    load: vi.fn(async (names: string[]) => ({
      loaded: names
        .filter((n) => n !== 'ghost')
        .map((n) => ({
          name: n,
          description: `${n} desc`,
          inputSchema: { type: 'object', properties: { p: { type: 'string' } } },
          serverId: 'fs',
          serverName: 'filesystem',
        })),
      skipped: names.filter((n) => n === 'ghost').map((n) => ({ name: n, reason: 'not found' })),
    })),
    status: vi.fn(() => []),
    ...over,
  } as unknown as PluginHub
}

const textOf = (r: { content: Array<{ type: string; text?: string }> }) =>
  (r.content[0] as { text: string }).text

const jsonOf = (r: { content: Array<{ type: string; text?: string }> }) =>
  JSON.parse((r.content[0] as { text: string }).text)

describe('tool::search — find external tools', () => {
  it('is named tool::search and declares the query argument', () => {
    expect(TOOL_SEARCH_NAME).toBe('tool::search')
  })

  it('returns the hits the hub reports', async () => {
    const hub = fakeHub()
    const r = await createToolSearchHandler(hub)({ q: 'read' }, ctx())
    const body = jsonOf(r)
    expect(body.count).toBe(1)
    expect(body.hits[0].name).toBe('read_file')
    expect(r.isError).toBeFalsy()
  })

  it('requires a query rather than returning everything by accident', async () => {
    const r = await createToolSearchHandler(fakeHub())({}, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/q is required/)
  })

  it('tells the model the next step — search alone is not enough to call', async () => {
    // Without this the model searches, sees a name, and tries to call it.
    const r = await createToolSearchHandler(fakeHub())({ q: 'x' }, ctx())
    expect(textOf(r)).toMatch(/load/i)
  })

  it('reports an empty result as a successful, empty search', async () => {
    const hub = fakeHub({ search: vi.fn(() => []) })
    const r = await createToolSearchHandler(hub)({ q: 'nothing' }, ctx())
    expect(r.isError).toBeFalsy()
    expect(jsonOf(r).count).toBe(0)
  })

  it('passes the limit through to the hub', async () => {
    const hub = fakeHub()
    await createToolSearchHandler(hub)({ q: 'x', limit: 5 }, ctx())
    expect(hub.search).toHaveBeenCalledWith('x', 5)
  })

  it('survives a hub that throws instead of taking the run down', async () => {
    // A broken plugin catalogue must not abort the turn: the model gets an
    // error result it can react to.
    const hub = fakeHub({
      search: vi.fn(() => {
        throw new Error('catalogue exploded')
      }),
    })
    const r = await createToolSearchHandler(hub)({ q: 'x' }, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/catalogue exploded/)
  })

  it('still reaches built-in extensions when the hub is broken', async () => {
    // `host::restart` is how a broken plugin ecosystem gets replaced; the
    // discovery step must not depend on the broken half to find it.
    const hub = fakeHub({
      search: vi.fn(() => {
        throw new Error('catalogue exploded')
      }),
    })
    const onDemand = {
      onDemandBriefs: () => [{ name: 'host::restart', brief: '重启宿主并重载插件系统' }],
      onDemandDefinitions: () => [],
      hasRegistered: () => true,
    } as unknown as Parameters<typeof createToolSearchHandler>[1]
    const r = await createToolSearchHandler(hub, onDemand)({ q: 'restart' }, ctx())
    expect(r.isError).toBeFalsy()
    const body = jsonOf(r)
    expect(body.hits[0].name).toBe('host::restart')
    expect(body.hubError).toMatch(/catalogue exploded/)
  })
})

describe('tool::load — admit external tools to the run', () => {
  it('is named tool::load', () => {
    expect(TOOL_LOAD_NAME).toBe('tool::load')
  })

  it('accepts a single name or an array, and merges them', async () => {
    const hub = fakeHub()
    const r = await createToolLoadHandler(hub)({ name: 'a', names: ['b'] }, ctx())
    expect(hub.load).toHaveBeenCalledWith(['a', 'b'])
    expect(jsonOf(r).loaded.map((x: { name: string }) => x.name)).toEqual(['a', 'b'])
  })

  it('requires at least one name', async () => {
    const r = await createToolLoadHandler(fakeHub())({}, ctx())
    expect(r.isError).toBe(true)
  })

  it('returns the full schema — the reason load exists', async () => {
    const r = await createToolLoadHandler(fakeHub())({ names: ['read_file'] }, ctx())
    expect(jsonOf(r).loaded[0].inputSchema.properties).toHaveProperty('p')
  })

  it('reports skipped tools with their reasons', async () => {
    const r = await createToolLoadHandler(fakeHub())({ names: ['ghost'] }, ctx())
    const body = jsonOf(r)
    expect(body.loaded).toEqual([])
    expect(body.skipped[0]).toMatchObject({ name: 'ghost', reason: 'not found' })
  })

  it('is an ERROR only when nothing at all loaded', async () => {
    const hub = fakeHub()
    const partial = await createToolLoadHandler(hub)({ names: ['a', 'ghost'] }, ctx())
    expect(partial.isError).toBeFalsy()
    const none = await createToolLoadHandler(hub)({ names: ['ghost'] }, ctx())
    expect(none.isError).toBe(true)
  })

  it('names the loaded tools so the model knows what became callable', async () => {
    const r = await createToolLoadHandler(fakeHub())({ names: ['a'] }, ctx())
    expect(jsonOf(r).advertisedNow).toEqual(['a'])
  })

  it('survives a hub that throws', async () => {
    const hub = fakeHub({
      load: vi.fn(async () => {
        throw new Error('hub down')
      }),
    })
    const r = await createToolLoadHandler(hub)({ names: ['a'] }, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/hub down/)
  })
})
