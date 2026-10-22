/**
 * The plugin lifecycle must be VISIBLE — this is the gap the design boards name.
 *
 * "A plugin is a first-class session: it mounts UI, reports its lifecycle, and
 * hands the host the child PIDs it owns. The host renders the report — it never
 * eavesdrops." Boards 04 and 06 show that report in the topbar and the registry.
 *
 * Every layer for it exists: the hub tracks `ServerStatus`, `PluginHubDeps`
 * has an `onStatus` hook, `AgentEvent` carries `pluginStatus`, the mapper routes
 * it, and the reducer renders it. What was missing is the WIRE — `onStatus` was
 * declared and called but no production caller ever passed one, so a plugin
 * could fail to start and the UI would show nothing at all. A plugin that is
 * broken and a plugin that was never declared looked identical.
 *
 * These tests pin the wire, not the layers: they fail if the hub's status stops
 * reaching the reducer.
 */
import { describe, expect, it } from 'vitest'
import { PluginHub } from '../src/plugin-hub/hub.js'
import { createComposition } from '../src/agent/composition.js'
import type { McpConnection } from '../src/plugin-hub/mcp-client.js'
import type { AppConfig } from '../src/config/index.js'
import type { ToolContext } from '../src/agent/types.js'
import type { AgentEvent } from '../src/feed/events.js'

const cfg = (): AppConfig =>
  ({
    stub: true,
    workspaceRoot: process.cwd(),
    configDir: '/tmp/waw-visible',
    llm: {
      model: 'stub',
      wireFormat: 'openai_chat',
      temperature: 0,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    plugins: { storePath: '/tmp/waw-visible/plugins.json', autoLoad: [], servers: [] },
  }) as AppConfig

const ctx = (): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/w',
})

const fakeConn = () =>
  ({
    id: 'echosrv',
    connect: async () => {},
    listTools: async () => [
      {
        name: 'echo_text',
        description: 'Echo',
        inputSchema: { type: 'object', properties: {} },
        serverId: 'echosrv',
        serverName: 'echosrv',
      },
    ],
    call: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    close: async () => {},
  }) as unknown as McpConnection

const srv = {
  id: 'echosrv',
  name: 'echo-srv',
  transport: 'stdio' as const,
  command: 'x',
  origin: 'config' as const,
}

describe('the hub reports its status to whoever is listening', () => {
  it('fires onStatus when a server becomes active', async () => {
    const seen: Array<{ id: string; state: string }> = []
    const hub = new PluginHub({
      servers: [srv],
      connect: fakeConn,
      onStatus: (s) => seen.push({ id: s.id, state: s.state }),
    })
    await hub.load(['echo_text'])
    expect(seen).toEqual([{ id: 'echosrv', state: 'active' }])
  })

  it('fires onStatus with the reason when a server fails', async () => {
    // The case that matters most: a plugin that cannot start has to say so.
    const seen: Array<{ state: string; error?: string }> = []
    const hub = new PluginHub({
      servers: [srv],
      connect: () =>
        ({
          ...fakeConn(),
          connect: async () => {
            throw new Error('spawn failed')
          },
        }) as unknown as McpConnection,
      onStatus: (s) => seen.push({ state: s.state, error: s.error }),
    })
    await hub.load(['echo_text'])
    expect(seen).toHaveLength(1)
    expect(seen[0]!.state).toBe('error')
    expect(seen[0]!.error).toMatch(/spawn failed/)
  })

  it('fires onStatus when a server is closed at teardown', async () => {
    const seen: string[] = []
    const hub = new PluginHub({
      servers: [srv],
      connect: fakeConn,
      onStatus: (s) => seen.push(s.state),
    })
    await hub.load(['echo_text'])
    await hub.dispose()
    expect(seen).toEqual(['active', 'done'])
  })
})

describe('loading a plugin through the real kernel reports it', () => {
  it('a server failure surfaces as a pluginStatus event the UI can render', async () => {
    // The whole point: the status made by the hub must reach the event stream
    // the App reduces, or the lifecycle is invisible to the user.
    const events: AgentEvent[] = []
    const hub = new PluginHub({
      servers: [{ id: 'ghost', name: 'ghost', transport: 'stdio', command: 'x', origin: 'config' }],
      connect: () =>
        ({
          id: 'ghost',
          connect: async () => {
            throw new Error('no such program')
          },
          listTools: async () => [],
          call: async () => ({ content: [] }),
          close: async () => {},
        }) as unknown as McpConnection,
      onStatus: (s) =>
        events.push({
          type: 'pluginStatus',
          uiId: s.id,
          lifecycle: s.state === 'active' ? 'active' : s.state === 'error' ? 'error' : 'done',
        }),
    })
    const c = createComposition(cfg(), { plugins: hub })
    await c.executor.call('tool::load', { names: ['nope'] }, ctx())
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'pluginStatus', uiId: 'ghost', lifecycle: 'error' })
  })

  it('PRODUCTION wires the sink: a real load through createPluginHub reports', async () => {
    // The gap this file exists for. Every layer above passes; what was missing is
    // that the hub built by PRODUCTION had no `onStatus` at all, so a plugin could
    // fail to start and nothing was ever reported anywhere. A test that injects
    // its own hub (like the one above) cannot see that — it supplies the very
    // wiring whose absence is the bug.
    //
    // So this drives `createPluginHub` itself, with a server that cannot start,
    // and asserts the sink production passes it actually fires.
    const { createPluginHub } = await import('../src/agent/composition.js')
    const seen: Array<{ id: string; state: string }> = []
    const hub = createPluginHub(
      {
        ...cfg(),
        plugins: {
          storePath: cfg().plugins.storePath,
          autoLoad: [],
          // A program that does not exist: the failure path, which is the one a
          // user most needs reported.
          servers: [
            {
              id: 'ghost',
              name: 'ghost',
              transport: 'stdio',
              command: 'definitely-not-a-real-program-xyz',
              origin: 'config',
            },
          ],
        },
      },
      (s) => seen.push({ id: s.id, state: s.state }),
    )
    await hub.load(['anything'])
    expect(seen).toEqual([{ id: 'ghost', state: 'error' }])
    await hub.dispose()
  })
})
