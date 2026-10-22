/**
 * Managing the catalogue at runtime — the registry must be MODIFIABLE.
 *
 * Reading a registry is not enough to run an ecosystem: a plugin that will not
 * start has to be retryable, one that is misbehaving has to be switchable off,
 * one that is obsolete has to be removable, and a new one has to be addable
 * without editing a file by hand and restarting.
 *
 * The hard part is not the buttons, it is what REMOVAL MEANS. A server owns a
 * child process, a slice of the tool catalogue, and possibly some names already
 * admitted to the run. Dropping only the declaration leaves all three behind —
 * tools that still answer `search` but can no longer be called, which is worse
 * than the server never having existed.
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
  origin: 'local',
  ...over,
})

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

describe('the status carries what a manager needs', () => {
  it('reports every server as enabled and its origin up front', () => {
    // The registry UI has to tell a switchable server from a config-declared one:
    // config is the user's own file, and removing it there would only come back
    // on the next boot.
    const { hub } = mkHub([srv('a'), srv('cfg', { origin: 'config' })])
    expect(hub.status().map((s) => [s.id, s.enabled, s.origin])).toEqual([
      ['a', true, 'local'],
      ['cfg', true, 'config'],
    ])
  })
})

describe('adding a server at runtime', () => {
  it('appears as idle, and is startable without a restart', async () => {
    const { hub, made } = mkHub([])
    hub.addServer(srv('newbie'))
    expect(hub.status().map((s) => [s.id, s.state])).toEqual([['newbie', 'idle']])
    const r = await hub.load(['newbie_tool'])
    expect(r.loaded.map((t) => t.name)).toEqual(['newbie_tool'])
    expect(made).toEqual(['newbie'])
  })

  it('replaces an existing declaration by id rather than duplicating it', () => {
    const { hub } = mkHub([srv('a')])
    hub.addServer(srv('a', { name: 'renamed' }))
    expect(hub.status()).toHaveLength(1)
    expect(hub.status()[0]!.name).toBe('renamed')
  })

  it('does not start the server on add — adding is not loading', async () => {
    const { hub, made } = mkHub([])
    hub.addServer(srv('quiet'))
    expect(made).toEqual([])
  })
})

describe('removing a server', () => {
  it('takes its tools out of the catalogue, not just the declaration', async () => {
    // The ghost-tool case. A removed server whose tools still answer `search`
    // would offer the model calls that can never run.
    const { hub } = mkHub([srv('a')])
    await hub.load(['a_tool'])
    expect(hub.search('a_tool')).toHaveLength(1)

    hub.removeServer('a')
    expect(hub.status()).toEqual([])
    expect(hub.search('a_tool')).toEqual([])
    expect(hub.isLoaded('a_tool')).toBe(false)
  })

  it('refuses a tool belonging to a removed server, as unknown', async () => {
    const { hub } = mkHub([srv('a')])
    await hub.load(['a_tool'])
    hub.removeServer('a')
    // Not "not loaded" — the tool is gone from the catalogue entirely, and the
    // two mistakes deserve different messages.
    await expect(hub.call('a_tool', {})).rejects.toThrow(/unknown tool/i)
  })

  it('closes the running process', async () => {
    const conn = fakeConn('a')
    const { hub } = mkHub([srv('a')], () => conn)
    await hub.load(['a_tool'])
    hub.removeServer('a')
    // Removal is synchronous for the caller; the close is fired, not awaited.
    await new Promise((r) => setImmediate(r))
    expect(conn.close).toHaveBeenCalled()
  })

  it('refuses to remove a config-declared server, and says why', () => {
    const { hub } = mkHub([srv('cfg', { origin: 'config' })])
    const r = hub.removeServer('cfg')
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/config/i)
    // …and it is still there.
    expect(hub.status().map((s) => s.id)).toEqual(['cfg'])
  })

  it('reports an unknown id rather than throwing', () => {
    const { hub } = mkHub([srv('a')])
    expect(hub.removeServer('ghost').ok).toBe(false)
  })
})

describe('disabling a server', () => {
  it('keeps the declaration but stops it and drops its tools', async () => {
    const { hub } = mkHub([srv('a')])
    await hub.load(['a_tool'])
    hub.setEnabled('a', false)
    // Disabled is not deleted: the entry survives (with its settings) so it can
    // be switched back on without re-entering anything.
    expect(hub.status().map((s) => [s.id, s.enabled, s.state])).toEqual([['a', false, 'idle']])
    expect(hub.search('a_tool')).toEqual([])
    expect(hub.isLoaded('a_tool')).toBe(false)
  })

  it('cannot be loaded while disabled', async () => {
    // The point of disabling: it must not start, no matter who asks.
    const { hub, made } = mkHub([srv('a')])
    hub.setEnabled('a', false)
    const r = await hub.load(['a_tool'])
    expect(r.loaded).toEqual([])
    expect(r.skipped[0]!.reason).toMatch(/disabled/i)
    expect(made).toEqual([])
  })

  it('can be re-enabled, and then loads normally', async () => {
    const { hub, made } = mkHub([srv('a')])
    hub.setEnabled('a', false)
    hub.setEnabled('a', true)
    const r = await hub.load(['a_tool'])
    expect(r.loaded).toHaveLength(1)
    expect(made).toEqual(['a'])
  })

  it('allows disabling a config-declared server', () => {
    // The asymmetry is deliberate: config servers can be switched OFF (a
    // session-level decision, no file written) but not deleted.
    const { hub } = mkHub([srv('cfg', { origin: 'config' })])
    hub.setEnabled('cfg', false)
    expect(hub.status()[0]!.enabled).toBe(false)
  })
})

describe('reloading a server', () => {
  it('re-reads the tool list, picking up a tool added while running', async () => {
    // A server's tool list is not frozen; a reload is how the catalogue catches
    // up without a restart.
    let tools = ['a_tool']
    const { hub } = mkHub([srv('a')], () => fakeConn('a', tools))
    await hub.load(['a_tool'])
    tools = ['a_tool', 'a_extra']

    await hub.reload('a')
    expect(hub.search('a_extra').map((h) => h.name)).toEqual(['a_extra'])
  })

  it('retries a server that failed to start', async () => {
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
    await hub.reload('flaky')
    expect(hub.status()[0]!.state).toBe('active')
  })

  it('drops the old tools before re-reading, so a withdrawn tool disappears', async () => {
    let tools = ['a_tool', 'a_gone']
    const { hub } = mkHub([srv('a')], () => fakeConn('a', tools))
    await hub.load(['a_tool'])
    expect(hub.search('a_gone')).toHaveLength(1)

    tools = ['a_tool']
    await hub.reload('a')
    expect(hub.search('a_gone')).toEqual([])
  })

  it('refuses to reload an unknown server rather than silently doing nothing', async () => {
    const { hub } = mkHub([srv('a')])
    await expect(hub.reload('ghost')).rejects.toThrow(/unknown/i)
  })
})
