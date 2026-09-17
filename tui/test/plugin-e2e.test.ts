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
import { describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'
import { PluginHub } from '../src/plugin-hub/hub.js'
import type { AppConfig } from '../src/config/index.js'
import type { McpConnection } from '../src/plugin-hub/mcp-client.js'
import type { ToolContext } from '../src/agent/types.js'

const cfg = (over: Partial<AppConfig> = {}): AppConfig =>
  ({
    stub: true,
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
  const c = createComposition(cfg(), { plugins: hub })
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

  it('a built-in still works with the ecosystem loaded (no mutual interference)', async () => {
    const { c } = compose()
    await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    const r = await c.executor.call('misc::echo', { text: 'hi' }, ctx())
    expect(r.isError).toBeFalsy()
  })

  it('a broken plugin does not stop the built-ins', async () => {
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
    const c = createComposition(cfg(), { plugins: hub })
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
    const c = createComposition(cfg(), { plugins: hub })
    await c.executor.call('tool::load', { names: ['get_weather'] }, ctx())
    await c.plugins.dispose()
    expect(closed).toBe(1)
  })
})
