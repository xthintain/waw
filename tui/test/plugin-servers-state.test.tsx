/**
 * The hub's server list has to reach the registry through the real App.
 *
 * Every layer existed and none of them were joined: the hub tracks
 * `ServerStatus`, `createPluginHub` takes an `onStatus` sink, `AgentEvent`
 * carries `pluginStatus`, and the registry can now draw a `ServerRow`. What
 * follows tests the WIRE between them — the part that was missing, and the
 * reason a real CLI run showed "(no plugins)" for a declared server.
 */
import { describe, expect, it } from 'vitest'
import { mountInWindow } from './render-real.js'
import { App } from '../src/app.js'
import { createElement } from 'react'
import type { Feed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { ServerRow } from '../src/plugin/model.js'

const row = (over: Partial<ServerRow> = {}): ServerRow => ({
  id: 'weather',
  name: 'weather',
  transport: 'stdio',
  state: 'active',
  toolCount: 2,
  pids: [],
  enabled: true,
  origin: 'local',
  ...over,
})

/** A feed that can push events and answer `pluginServers()`. */
function feedWith(servers: ServerRow[]) {
  let cb: ((e: AgentEvent) => void) | null = null
  const feed: Feed = {
    subscribe: (fn) => {
      cb = fn
      return () => {
        cb = null
      }
    },
    run: () => {},
    respond: () => {},
    cancel: () => {},
    pluginServers: () => servers,
  }
  return { feed, emit: (e: AgentEvent) => cb?.(e) }
}

/** Open the registry overlay and return the frame. */
async function openRegistry(feed: Feed): Promise<string> {
  const m = await mountInWindow(120, 34, createElement(App, { feed }))
  for (const ch of '/plugins') await m.send(ch)
  await m.send('\r')
  await new Promise((r) => setTimeout(r, 120))
  const frame = m.rows().join('\n')
  m.unmount()
  return frame
}

describe('the registry shows the ecosystem the feed reports', () => {
  it('lists a declared tool server, which mounts no UI', async () => {
    const { feed } = feedWith([row()])
    const frame = await openRegistry(feed)
    // The whole point: a tool-only plugin is visible.
    expect(frame).toContain('weather')
    expect(frame).toContain('stdio')
  })

  it('shows a failed server with its reason', async () => {
    const { feed } = feedWith([
      row({ id: 'broken', name: 'broken', state: 'error', error: 'spawn ENOENT' }),
    ])
    const frame = await openRegistry(feed)
    expect(frame).toContain('broken')
    expect(frame).toContain('spawn ENOENT')
  })

  it('says the ecosystem is empty when the feed reports nothing', async () => {
    const { feed } = feedWith([])
    const frame = await openRegistry(feed)
    expect(frame).toMatch(/no plugins/i)
  })
})

describe('the registry follows the hub as it changes', () => {
  it('picks up a status pushed after the overlay is already open', async () => {
    // A plugin that fails while the user is looking at the registry must update
    // in place — the lifecycle is live, not a snapshot taken on open.
    const { feed, emit } = feedWith([])
    const m = await mountInWindow(120, 34, createElement(App, { feed }))
    for (const ch of '/plugins') await m.send(ch)
    await m.send('\r')
    await new Promise((r) => setTimeout(r, 120))
    expect(m.rows().join('\n')).toMatch(/no plugins/i)

    emit({
      type: 'pluginStatus',
      uiId: 'late',
      lifecycle: 'error',
      server: row({ id: 'late', name: 'late', state: 'error', error: 'boom' }),
    })
    await new Promise((r) => setTimeout(r, 120))
    const frame = m.rows().join('\n')
    m.unmount()
    expect(frame).toContain('late')
  })
})

describe('the feed exposes the server list', () => {
  it('kernelFeed answers pluginServers() from its hub', async () => {
    // The production path: `App` builds `kernelFeed()`, whose hub is the real
    // one. Without this method the App has no way to read the catalogue at all.
    const { kernelFeed } = await import('../src/feed/feed.js')
    const feed = kernelFeed()
    expect(typeof feed.pluginServers).toBe('function')
    expect(Array.isArray(feed.pluginServers!())).toBe(true)
  })
})
