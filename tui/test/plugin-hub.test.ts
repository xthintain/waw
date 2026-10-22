/**
 * The plugin hub — the ecosystem's public face.
 *
 * It is the ONLY thing the built-in layer talks to. The two built-in tools
 * (`tool::search` / `tool::load`) call `search()` and `load()` here; everything
 * else — transports, connections, the store, idle reaping — stays behind this
 * boundary. That way the built-in registry never learns what MCP is, and this
 * module never learns what a built-in tool is.
 *
 * Lifecycle is LAZY: a declared server is only started when something asks for
 * its tools. Booting a CLI must not spawn a dozen child processes for servers
 * the session may never use, and a server that fails to start must not stop the
 * others from working.
 */
import { describe, expect, it, vi } from 'vitest'
import { PluginHub } from '../src/plugin-hub/hub.js'
import type { McpConnection } from '../src/plugin-hub/mcp-client.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

const srv = (id: string, over: Partial<PluginServer> = {}): PluginServer => ({
  id,
  name: id,
  transport: 'stdio',
  command: 'node',
  origin: 'config',
  ...over,
})

/** A connection stub: one tool named after the server. */
function fakeConn(id: string, tools = [`${id}_tool`]) {
  return {
    id,
    connect: vi.fn(async () => {}),
    listTools: vi.fn(async () =>
      tools.map((n) => ({
        name: n,
        description: `${n} desc`,
        inputSchema: { type: 'object', properties: { p: { type: 'string' } } },
        serverId: id,
        serverName: id,
      })),
    ),
    call: vi.fn(async () => ({ content: [{ type: 'text', text: `${id} ran` }] })),
    close: vi.fn(async () => {}),
  }
}

/** Build a hub whose connections are all stubs, recording what was created. */
function mkHub(
  servers: PluginServer[],
  connFor: (s: PluginServer) => unknown = (s) => fakeConn(s.id),
) {
  const made: string[] = []
  const hub = new PluginHub({
    servers,
    connect: (s) => {
      made.push(s.id)
      return connFor(s) as unknown as McpConnection
    },
  })
  return { hub, made }
}

describe('PluginHub — nothing starts until it is asked for', () => {
  it('starts no connection on construction', () => {
    const { made } = mkHub([srv('a'), srv('b')])
    expect(made).toEqual([])
  })

  it('reports every declared server as idle up front', () => {
    const { hub } = mkHub([srv('a'), srv('b')])
    expect(hub.status().map((s) => [s.id, s.state])).toEqual([
      ['a', 'idle'],
      ['b', 'idle'],
    ])
  })

  it('starts only the server whose tool was asked for', async () => {
    const { hub, made } = mkHub([srv('a'), srv('b')])
    await hub.load(['a_tool'])
    expect(made).toEqual(['a'])
  })

  it('does not start a server twice on repeated loads', async () => {
    const { hub, made } = mkHub([srv('a')])
    await hub.load(['a_tool'])
    await hub.load(['a_tool'])
    expect(made).toEqual(['a'])
  })
})

describe('PluginHub — load brings external tools into the run', () => {
  it('returns the full definition for a loaded tool', async () => {
    const { hub } = mkHub([srv('a')])
    const r = await hub.load(['a_tool'])
    expect(r.loaded.map((t) => t.name)).toEqual(['a_tool'])
    // The schema is what `load` exists to deliver.
    expect(r.loaded[0]!.inputSchema.properties).toHaveProperty('p')
  })

  it('reports an unknown name as skipped, with a reason', async () => {
    const { hub } = mkHub([srv('a')])
    const r = await hub.load(['ghost'])
    expect(r.loaded).toEqual([])
    expect(r.skipped[0]).toMatchObject({ name: 'ghost' })
    expect(r.skipped[0]!.reason).toMatch(/not found/i)
  })

  it('deduplicates repeated names in one call', async () => {
    const { hub } = mkHub([srv('a')])
    const r = await hub.load(['a_tool', 'a_tool'])
    expect(r.loaded).toHaveLength(1)
  })

  it('loads a tool whose name has NO prefix relation to its server', async () => {
    // The naming convention (`{id}_tool`) holds for the tests above because they
    // invent it. A real MCP server names its tools however it likes: the server
    // is `weather` and the tool is `get_weather`. A cold `load` of that name —
    // from config or from the user — must still find it, or every real plugin is
    // unreachable until something happens to warm the catalogue first.
    const { hub, made } = mkHub([srv('weather')], () => fakeConn('weather', ['get_weather']))
    const r = await hub.load(['get_weather'])
    expect(r.loaded.map((t) => t.name)).toEqual(['get_weather'])
    expect(made).toEqual(['weather'])
  })

  it('finds the owner by starting servers in order, stopping at the first match', async () => {
    const { hub, made } = mkHub([srv('a'), srv('b'), srv('c')], (s) =>
      fakeConn(s.id, s.id === 'b' ? ['get_weather'] : [`${s.id}_tool`]),
    )
    const r = await hub.load(['get_weather'])
    expect(r.loaded.map((t) => t.name)).toEqual(['get_weather'])
    // `c` never had to start: discovery stops as soon as the tool is found.
    expect(made).toEqual(['a', 'b'])
  })

  it('still reports not found when no declared server offers the name', async () => {
    // The fallback must not turn a genuine typo into "try harder forever".
    const { hub } = mkHub([srv('a')], () => fakeConn('a', ['a_tool']))
    const r = await hub.load(['ghost'])
    expect(r.loaded).toEqual([])
    expect(r.skipped[0]!.reason).toMatch(/not found/i)
  })

  it('starts a degraded server without stopping the healthy ones', async () => {
    // One broken plugin must cost only itself — a hub that dies with its first
    // failure makes every plugin a single point of failure.
    const { hub } = mkHub([srv('bad'), srv('good')], (s) =>
      s.id === 'bad'
        ? { ...fakeConn('bad'), connect: vi.fn(async () => Promise.reject(new Error('boom'))) }
        : fakeConn('good'),
    )
    const r = await hub.load(['bad_tool', 'good_tool'])
    expect(r.loaded.map((t) => t.name)).toEqual(['good_tool'])
    expect(r.skipped[0]!.name).toBe('bad_tool')
    expect(r.skipped[0]!.reason).toMatch(/boom/)
  })

  it('marks a failed server as error, and lets another load retry it', async () => {
    let fail = true
    const { hub } = mkHub([srv('flaky')], () => ({
      ...fakeConn('flaky'),
      connect: vi.fn(async () => {
        if (fail) throw new Error('nope')
      }),
    }))
    await hub.load(['flaky_tool'])
    expect(hub.status()[0]!.state).toBe('error')
    fail = false
    const r = await hub.load(['flaky_tool'])
    expect(r.loaded).toHaveLength(1)
    expect(hub.status()[0]!.state).toBe('active')
  })
})

describe('PluginHub — search reads the catalogue, starting nothing', () => {
  it('finds nothing before any server has been loaded', () => {
    // Search must stay cheap: it reads what is KNOWN, and starting servers to
    // answer a search would make the first search cost a dozen processes.
    const { hub, made } = mkHub([srv('a')])
    expect(hub.search('a_tool')).toEqual([])
    expect(made).toEqual([])
  })

  it('finds a tool after its server has been loaded', async () => {
    const { hub } = mkHub([srv('a')])
    await hub.load(['a_tool'])
    const hits = hub.search('a_tool')
    expect(hits.map((h) => h.name)).toEqual(['a_tool'])
  })

  it('returns briefs, not schemas', async () => {
    const { hub } = mkHub([srv('a')])
    await hub.load(['a_tool'])
    const [hit] = hub.search('a_tool')
    expect(hit!.brief).toBe('a_tool desc')
    expect('inputSchema' in hit!).toBe(false)
  })

  it('searches the tools of every loaded server', async () => {
    const { hub } = mkHub([srv('a'), srv('b')])
    await hub.load(['a_tool', 'b_tool'])
    expect(hub.search('_tool')).toHaveLength(2)
  })
})

describe('PluginHub — calling a tool', () => {
  it('routes a call to the owning server', async () => {
    const conn = fakeConn('a')
    const { hub } = mkHub([srv('a')], () => conn)
    await hub.load(['a_tool'])
    const r = await hub.call('a_tool', { p: 'x' })
    expect(conn.call).toHaveBeenCalledWith('a_tool', { p: 'x' })
    expect(r.content[0]).toEqual({ type: 'text', text: 'a ran' })
  })

  it('counts a call so search ranks by use', async () => {
    const { hub } = mkHub([srv('a'), srv('b')])
    await hub.load(['a_tool', 'b_tool'])
    await hub.call('b_tool', {})
    expect(hub.search('_tool').map((h) => h.name)[0]).toBe('b_tool')
  })

  it('refuses a catalogued tool that was never loaded', async () => {
    // The gate that makes `load` meaningful. Once a server is live ALL its tools
    // are catalogued, but only the ones explicitly loaded may run — otherwise
    // the model could call any tool it guessed the name of.
    const { hub } = mkHub([srv('a')], () => fakeConn('a', ['a_tool', 'a_other']))
    await hub.load(['a_tool'])
    expect(hub.isLoaded('a_tool')).toBe(true)
    expect(hub.isLoaded('a_other')).toBe(false)
    await expect(hub.call('a_other', {})).rejects.toThrow(/not loaded/i)
  })

  it('explains an unknown tool rather than failing obscurely', async () => {
    // Nothing has ever been catalogued under this name — a different mistake
    // from "catalogued but not loaded", and worth a different message.
    const { hub } = mkHub([srv('a')])
    await expect(hub.call('ghost', {})).rejects.toThrow(/unknown tool/i)
  })
})

describe('PluginHub — teardown', () => {
  it('closes every live connection', async () => {
    const a = fakeConn('a')
    const b = fakeConn('b')
    const { hub } = mkHub([srv('a'), srv('b')], (s) => (s.id === 'a' ? a : b))
    await hub.load(['a_tool', 'b_tool'])
    await hub.dispose()
    expect(a.close).toHaveBeenCalled()
    expect(b.close).toHaveBeenCalled()
  })

  it('is safe to dispose twice, and without anything loaded', async () => {
    const { hub } = mkHub([srv('a')])
    await hub.dispose()
    await hub.dispose()
  })
})
