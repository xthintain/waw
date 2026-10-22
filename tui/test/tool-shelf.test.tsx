/**
 * `/tools` and `/plugins` must agree.
 *
 * Both screens describe one ecosystem, and `/tools` was the one lying: a static
 * array rendered on a pane that never consulted the session. This drives the App
 * with a feed that reports a REAL inventory and a real server, so the pane can be
 * checked against something that exists rather than against itself.
 *
 * Rendered in a pinned 120-column window: `/tools` docks a right-hand pane, and
 * the layout sheds side panes as the terminal narrows — at the default test width
 * the pane is squeezed out and the assertion would measure the width instead of
 * the shelf.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { App } from '../src/app.js'
import { mountInWindow } from './render-real.js'
import type { Feed } from '../src/feed/feed.js'
import type { ServerRow } from '../src/plugin/model.js'
import type { ToolEntry } from '../src/input/toolIndex.js'

const srv = (over: Partial<ServerRow> = {}): ServerRow => ({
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

const inventory = (): ToolEntry[] => [
  { kind: 'tool', name: 'echo', desc: 'repeat text', state: 'loaded' },
  { kind: 'tool', name: 'shell-exec', desc: 'run a pwsh command', state: 'loaded' },
  { kind: 'mcp', name: 'weather', desc: 'stdio · 2 tools', state: 'loaded' },
]

function shelfFeed(): Feed {
  return {
    subscribe() {
      return () => {}
    },
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    pluginServers: () => [srv()],
    toolInventory: () => inventory(),
  }
}

/** Open `/tools` and return the frame with the shelf painted. */
async function openTools(): Promise<{ frame: string; unmount: () => void }> {
  const t = await mountInWindow(120, 34, createElement(App, { feed: shelfFeed() }))
  await t.send('/tools')
  await t.send('\r')
  const t0 = Date.now()
  while (Date.now() - t0 < 2000) {
    const frame = t.rows().join('\n')
    if (frame.includes('shell-exec')) return { frame, unmount: t.unmount }
    await new Promise((r) => setTimeout(r, 10))
  }
  const frame = t.rows().join('\n')
  t.unmount()
  throw new Error(`the shelf never painted:\n${frame}`)
}

describe('the /tools pane shows the live session', () => {
  it('lists the registered tools and the ecosystem’s servers', async () => {
    const { frame, unmount } = await openTools()
    unmount()
    expect(frame).toContain('shell-exec')
    expect(frame).toContain('weather')
  })

  it('drops the demo list that used to stand in for it', async () => {
    const { frame, unmount } = await openTools()
    unmount()
    for (const fiction of ['mcp-context7', 'mcp-browser', 'mcp-code', 'mcp-llm', 'web::search'])
      expect(frame).not.toContain(fiction)
  })
})
