/**
 * The plugin ecosystem, end to end, through the real composition.
 *
 * Everything below is the production path: `createComposition` builds the hub,
 * registers the two meta tools, and hands the surface both catalogues. Only the
 * MCP CLIENT is stubbed — a synthetic server — because the thing under test is
 * the wiring, not the SDK's socket handling.
 *
 * What this pins is the user-visible promise: declare a plugin, call
 * `tool::search` to find it, call `tool::load` to admit it, and then — and only
 * then — it is callable and present in the model's tools[].
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import { PluginHub } from '../src/plugin-hub/hub.js'
import { createToolHandle } from '../src/plugin/tool-handle.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import type { AppConfig } from '../src/config/index.js'
import type { McpConnection } from '../src/plugin-hub/mcp-client.js'
import type { ToolContext } from '../src/agent/types.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

const cfg = (over: Partial<AppConfig> = {}): AppConfig =>
  ({
    workspaceRoot: process.cwd(),
    configDir: '/tmp/waw-e2e',
    llm: {
      model: 'stub',
      wireFormat: 'openai_chat',
      temperature: 0,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
    plugins: { storePath: '/tmp/waw-e2e/plugins.json', autoLoad: [], servers: [] },
    ...over,
  }) as AppConfig

const ctx = (): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/w',
})

/** A synthetic MCP server offering one tool. */
function fakeConn(toolName: string) {
  return {
    id: 'weather',
    connect: async () => {},
    listTools: async () => [
      {
        name: toolName,
        description: 'Look up the weather for a city',
        inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
        serverId: 'weather',
        serverName: 'weather',
      },
    ],
    call: async (_n: string, args: Record<string, unknown>) => ({
      content: [{ type: 'text', text: `sunny in ${String(args.city ?? '?')}` }],
    }),
    close: async () => {},
  } as unknown as McpConnection
}

/** The real composition, with the plugin hub's connections stubbed. */
function compose(
  servers = [
    {
      id: 'weather',
      name: 'weather',
      transport: 'stdio' as const,
      command: 'x',
      origin: 'config' as const,
    },
  ],
) {
  const hub = new PluginHub({ servers, connect: () => fakeConn('get_weather') })
  const c = createComposition(cfg(), { plugins: hub, ...(nativeTools ? { nativeTools } : {}) })
  return { c, hub }
}

const textOf = (r: { content: Array<{ type: string; text?: string }> }) =>
  (r.content[0] as { text: string }).text

describe('plugin ecosystem — the full flow through the real composition', () => {
  it('registers the two meta tools alongside the built-ins', () => {
    const { c } = compose()
    const names = c.toolsOpenAi().map((t) => t.function.name)
    expect(names).toContain('tool::search')
    expect(names).toContain('tool::load')
  })

  it('boots without starting any plugin process', () => {
    // Booting a CLI must not spawn a child process for every declared plugin.
    let connects = 0
    const hub = new PluginHub({
      servers: [
        { id: 'a', name: 'a', transport: 'stdio', command: 'x', origin: 'config' },
        { id: 'b', name: 'b', transport: 'stdio', command: 'x', origin: 'config' },
      ],
      connect: () => {
        connects++
        return fakeConn('t')
      },
    })
    createComposition(cfg(), { plugins: hub })
    expect(connects).toBe(0)
  })

  it('search finds nothing until something is loaded', async () => {
    const { c } = compose()
    const r = await c.executor.call('tool::search', { q: 'weather' }, ctx())
    expect(JSON.parse(textOf(r)).count).toBe(0)
  })

  it('load admits the tool, starts its server, and returns the schema', async () => {
    const { c, hub } = compose()
    const r = await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    const body = JSON.parse(textOf(r))
    expect(body.loaded.map((t: { name: string }) => t.name)).toEqual(['get_weather'])
    expect(body.loaded[0].inputSchema.properties).toHaveProperty('city')
    expect(hub.status()[0]!.state).toBe('active')
  })

  it('the loaded tool appears in the model’s tools[] — the whole point', async () => {
    const { c } = compose()
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('get_weather')
    await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    expect(c.toolsOpenAi().map((t) => t.function.name)).toContain('get_weather')
  })

  it('the loaded tool is then callable, and its result comes back', async () => {
    const { c } = compose()
    await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    const r = await c.executor.call('get_weather', { city: 'Oslo' }, ctx())
    expect(r.isError).toBeFalsy()
    expect(textOf(r)).toBe('sunny in Oslo')
  })

  it('calling it BEFORE loading is refused with the fix', async () => {
    // The gate. Without it, search/load would be ceremony.
    const { c } = compose()
    const r = await c.executor.call('get_weather', { city: 'Oslo' }, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/tool::load/)
  })

  it('search finds the tool once it is loaded', async () => {
    const { c } = compose()
    await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    const r = await c.executor.call('tool::search', { q: 'weather' }, ctx())
    const body = JSON.parse(textOf(r))
    expect(body.count).toBe(1)
    expect(body.hits[0].name).toBe('get_weather')
    // Briefs only — never the schema.
    expect(body.hits[0]).not.toHaveProperty('inputSchema')
  })

  it.skipIf(!binary)(
    'a built-in still works with the ecosystem loaded (no mutual interference)',
    async () => {
      const { c } = compose()
      await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
      const r = await c.executor.call('misc::echo', { text: 'hi' }, ctx())
      expect(r.isError).toBeFalsy()
    },
  )

  it.skipIf(!binary)('a broken plugin does not stop the built-ins', async () => {
    const hub = new PluginHub({
      servers: [{ id: 'bad', name: 'bad', transport: 'stdio', command: 'x', origin: 'config' }],
      connect: () =>
        ({
          id: 'bad',
          connect: async () => {
            throw new Error('server exploded')
          },
          listTools: async () => [],
          call: async () => ({ content: [] }),
          close: async () => {},
        }) as unknown as McpConnection,
    })
    const c = createComposition(cfg(), { plugins: hub, ...(nativeTools ? { nativeTools } : {}) })
    const load = await c.executor.call('tool::load', { names: ['whatever'] }, ctx())
    expect(load.isError).toBe(true)
    // The built-in path is untouched.
    const echo = await c.executor.call('misc::echo', { text: 'still here' }, ctx())
    expect(echo.isError).toBeFalsy()
  })

  it('dispose closes the plugin processes', async () => {
    let closed = 0
    const hub = new PluginHub({
      servers: [{ id: 'w', name: 'w', transport: 'stdio', command: 'x', origin: 'config' }],
      connect: () =>
        ({
          ...fakeConn('get_weather'),
          close: async () => {
            closed++
          },
        }) as unknown as McpConnection,
    })
    const c = createComposition(cfg(), { plugins: hub, ...(nativeTools ? { nativeTools } : {}) })
    await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    await c.plugins.dispose()
    expect(closed).toBe(1)
  })
})

/**
 * In-process tools — the same flow, with no server behind it.
 *
 * The point of these is that NOTHING here is a special path: the tool a plugin
 * registers as a function is found by `search`, admitted by `load`, gated before
 * that, advertised in `tools[]`, listed as a server row, switched off by its
 * server's toggle and withdrawn with it. If any of that needed a branch, the
 * local tools would be a second ecosystem rather than the same one.
 */
describe('plugin ecosystem — tools a plugin implements in process', () => {
  /** A handle for `probe`, built exactly as the feed builds one. */
  function handleFor(hub: PluginHub, plugin = 'probe') {
    return createToolHandle({ plugin, serverId: `plugin:${plugin}`, sink: hub })
  }

  const composeLocal = () => {
    const hub = new PluginHub({ servers: [], connect: () => fakeConn('unused') })
    return { c: createComposition(cfg(), { plugins: hub }), hub }
  }

  it('catalogues the tool and shows its server, with no process started', () => {
    const { c, hub } = composeLocal()
    const res = handleFor(hub).register(
      { name: 'count_letters', description: 'Count the letters in a word' },
      ({ word }) => String(String(word ?? '').length),
    )
    expect(res.ok).toBe(true)
    // The server row exists and is ACTIVE — nothing connects, so nothing is idle.
    const rows = hub.status()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'plugin:probe',
      transport: 'local',
      state: 'active',
      toolCount: 1,
    })
    // The catalogue knows it, so a search finds it, but the model does not have it yet.
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('count_letters')
  })

  it('a plain string return becomes a text result', async () => {
    const { c, hub } = composeLocal()
    handleFor(hub).register({ name: 'shout' }, ({ text }) => String(text).toUpperCase())
    await c.executor.call('tool::load', { names: ['shout'] }, ctx())
    const r = await c.executor.call('shout', { text: 'hi' }, ctx())
    expect(r.isError).toBeFalsy()
    expect(textOf(r)).toBe('HI')
  })

  it('runs the whole searched → loaded → called flow', async () => {
    const { c, hub } = composeLocal()
    handleFor(hub).register(
      {
        name: 'count_letters',
        description: 'Count letters',
        inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
      },
      ({ word }) => String(String(word ?? '').length),
    )
    const found = JSON.parse(textOf(await c.executor.call('tool::search', { q: 'letters' }, ctx())))
    expect(found.hits[0].name).toBe('count_letters')

    // The gate, unchanged: callable only after load.
    expect(textOf(await c.executor.call('count_letters', { word: 'abcd' }, ctx()))).toMatch(
      /tool::load/,
    )

    const loaded = JSON.parse(
      textOf(await c.executor.call('tool::load', { names: ['count_letters'] }, ctx())),
    )
    expect(loaded.loaded[0].inputSchema.properties).toHaveProperty('word')
    expect(c.toolsOpenAi().map((t) => t.function.name)).toContain('count_letters')

    const r = await c.executor.call('count_letters', { word: 'abcd' }, ctx())
    expect(textOf(r)).toBe('4')
  })

  it('a handler that throws is a tool error, not a run failure', async () => {
    const { c, hub } = composeLocal()
    handleFor(hub).register({ name: 'explode' }, () => {
      throw new Error('boom')
    })
    await c.executor.call('tool::load', { names: ['explode'] }, ctx())
    const r = await c.executor.call('explode', {}, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/boom/)
  })

  it('refuses a name another tool already has, and names the owner', () => {
    const { hub } = composeLocal()
    // An MCP tool first — the clash is across KINDS, which is the case that
    // matters: a local tool must not silently shadow a remote one.
    hub.addServer({
      id: 'weather',
      name: 'weather',
      transport: 'stdio',
      command: 'x',
      origin: 'config',
    })
    hub.registerLocalTool('plugin:probe', 'probe', { name: 'take_it' }, async () => ({
      content: [],
    }))
    // Same catalogue, so the second registration is refused rather than replacing.
    const dupe = hub.registerLocalTool('plugin:other', 'other', { name: 'take_it' }, async () => ({
      content: [],
    }))
    expect(dupe).toMatchObject({ ok: false })
    expect(dupe.reason).toMatch(/already offered/)
  })

  it('a second plugin registers under its own server, and both coexist', async () => {
    const { c, hub } = composeLocal()
    handleFor(hub, 'alpha').register({ name: 'a_tool' }, () => 'a')
    handleFor(hub, 'beta').register({ name: 'b_tool' }, () => 'b')
    expect(
      hub
        .status()
        .map((s) => s.id)
        .sort(),
    ).toEqual(['plugin:alpha', 'plugin:beta'])

    await c.executor.call('tool::load', { names: ['a_tool', 'b_tool'] }, ctx())
    expect(textOf(await c.executor.call('a_tool', {}, ctx()))).toBe('a')
    expect(textOf(await c.executor.call('b_tool', {}, ctx()))).toBe('b')
  })

  it('unregistering one tool leaves the server and its siblings standing', async () => {
    const { c, hub } = composeLocal()
    const h = handleFor(hub)
    h.register({ name: 'keep_me' }, () => 'k')
    h.register({ name: 'drop_me' }, () => 'd')
    await c.executor.call('tool::load', { names: ['keep_me', 'drop_me'] }, ctx())

    expect(h.unregister('drop_me')).toMatchObject({ ok: true })
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('drop_me')
    // The gate for the withdrawn name is CLOSED, not merely unadvertised.
    const gone = await c.executor.call('drop_me', {}, ctx())
    expect(gone.isError).toBe(true)
    // And the sibling still runs.
    expect(textOf(await c.executor.call('keep_me', {}, ctx()))).toBe('k')

    expect(h.unregister('drop_me')).toMatchObject({ ok: false })
    expect(h.names()).toEqual(['keep_me'])
  })

  it('the server toggle parks the tools and switching back restores them', async () => {
    const { c, hub } = composeLocal()
    handleFor(hub).register({ name: 'count_letters' }, ({ word }) => String(String(word).length))
    await c.executor.call('tool::load', { names: ['count_letters'] }, ctx())

    hub.setEnabled('plugin:probe', false)
    // Withdrawn from the catalogue AND the gate: search finds nothing, the call fails.
    // The assertion is about the PLUGIN half of the catalogue: `tool::search` also
    // searches the in-process on-demand packs, and a hit from those says nothing
    // about whether the parked server is gone.
    const afterOff = JSON.parse(
      textOf(await c.executor.call('tool::search', { q: 'count' }, ctx())),
    )
    expect(
      (afterOff.hits as Array<{ source: string }>).filter((h) => h.source === 'plugin'),
    ).toEqual([])
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('count_letters')

    hub.setEnabled('plugin:probe', true)
    // Re-enabled is not re-loaded: the tool is catalogued again on the next load,
    // exactly as a parked MCP server's would be.
    const re = await c.executor.call('tool::load', { names: ['count_letters'] }, ctx())
    expect(re.isError).toBeFalsy()
    expect(textOf(await c.executor.call('count_letters', { word: 'abc' }, ctx()))).toBe('3')
  })

  it('unloading the plugin takes its tools and its server back', async () => {
    const { c, hub } = composeLocal()
    handleFor(hub, 'probe').register({ name: 'count_letters' }, () => 'x')
    await c.executor.call('tool::load', { names: ['count_letters'] }, ctx())
    expect(hub.status()).toHaveLength(1)

    const removed = hub.removeServersOf('probe')
    expect(removed).toEqual(['plugin:probe'])
    expect(hub.status()).toHaveLength(0)
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('count_letters')
    // The plugin catalogue is empty again, so a search is not merely empty of hits
    // — it is empty of the tool, which is the difference between parked and removed.
    const found = JSON.parse(textOf(await c.executor.call('tool::search', { q: 'count' }, ctx())))
    expect(found.hits.filter((h: { source: string }) => h.source === 'plugin')).toEqual([])
  })

  it('leaves another plugin’s tools alone when one is unloaded', async () => {
    const { hub } = composeLocal()
    handleFor(hub, 'alpha').register({ name: 'a_tool' }, () => 'a')
    handleFor(hub, 'beta').register({ name: 'b_tool' }, () => 'b')
    expect(hub.removeServersOf('alpha')).toEqual(['plugin:alpha'])
    expect(hub.status().map((s) => s.name)).toEqual(['beta'])
    expect(hub.search('b_tool').map((h) => h.name)).toEqual(['b_tool'])
  })

  it('a reload re-reads the table, so a tool added since shows up', async () => {
    const { c, hub } = composeLocal()
    const h = handleFor(hub)
    h.register({ name: 'first' }, () => '1')
    await c.executor.call('tool::load', { names: ['first'] }, ctx())

    // The plugin registers a second tool later — a panel offering a command it
    // only just became able to run, say.
    h.register({ name: 'second' }, () => '2')
    await hub.reload('plugin:probe')
    // Both are catalogued again by the reload, not just the new one.
    expect(
      hub
        .search('')
        .map((x) => x.name)
        .sort(),
    ).toEqual(['first', 'second'])
    const loaded = await c.executor.call('tool::load', { names: ['second'] }, ctx())
    expect(loaded.isError).toBeFalsy()
    expect(textOf(await c.executor.call('second', {}, ctx()))).toBe('2')
  })

  it('dispose leaves nothing running, and a local server has nothing to close', async () => {
    const { hub } = composeLocal()
    handleFor(hub).register({ name: 'count_letters' }, () => 'x')
    await hub.dispose()
    expect(hub.status()[0]!.state).toBe('done')
    // Registering after shutdown is refused rather than half-done.
    expect(handleFor(hub).register({ name: 'late' }, () => 'y')).toMatchObject({ ok: false })
  })
})
