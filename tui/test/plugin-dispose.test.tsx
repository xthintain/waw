/**
 * Leaving the CLI must take the plugin processes with it.
 *
 * A stdio plugin is a CHILD PROCESS the hub spawned. The hub knows how to close
 * them (`dispose`), but knowing is not doing: if nothing calls it, every plugin
 * the session loaded outlives the CLI as an orphan, still holding its pipes and
 * whatever it was doing. The e2e test missed this because it called `dispose()`
 * itself — the question here is whether anything in PRODUCTION ever does.
 *
 * Quit is the one place the process leaves (ctrl+c, `/quit`, File ▸ Quit all
 * reduce to `quitRequested`), so that is where the teardown has to run.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { mountInWindow } from './render-real.js'
import { App } from '../src/app.js'
import type { Feed } from '../src/feed/feed.js'

describe('quitting the CLI disposes the plugin ecosystem', () => {
  it('calls feed.dispose() when the user quits', async () => {
    let disposed = 0
    const feed: Feed = {
      subscribe: () => () => {},
      run: () => {},
      respond: () => {},
      cancel: () => {},
      dispose: () => {
        disposed++
      },
    }
    let quit = 0
    const m = await mountInWindow(100, 30, createElement(App, { feed, onQuit: () => quit++ }))
    // ctrl+c — routed through the App's key handler to `quitRequested`.
    await m.send('')
    await new Promise((r) => setTimeout(r, 60))
    m.unmount()
    expect(quit).toBe(1)
    // The teardown is the point: a quit that leaves child processes behind is a
    // leak the user cannot see until their machine is full of stale servers.
    expect(disposed).toBe(1)
  })

  it('a feed without dispose still quits cleanly', async () => {
    // `dispose` is optional on the interface: a test feed, or an older caller,
    // must not make quitting throw.
    const feed: Feed = {
      subscribe: () => () => {},
      run: () => {},
      respond: () => {},
      cancel: () => {},
    }
    let quit = 0
    const m = await mountInWindow(100, 30, createElement(App, { feed, onQuit: () => quit++ }))
    await m.send('')
    await new Promise((r) => setTimeout(r, 60))
    m.unmount()
    expect(quit).toBe(1)
  })

  it('waits for an async dispose before leaving', async () => {
    // The real case: the MCP SDK's close ends the server's stdin and then waits
    // for it to exit, falling back to signals. Exiting the moment `dispose()` is
    // CALLED would race that and orphan the child — so the order is the whole
    // assertion: reap finishes, THEN quit.
    const order: string[] = []
    const feed: Feed = {
      subscribe: () => () => {},
      run: () => {},
      respond: () => {},
      cancel: () => {},
      dispose: async () => {
        await new Promise((r) => setTimeout(r, 40))
        order.push('reaped')
      },
    }
    const m = await mountInWindow(
      100,
      30,
      createElement(App, { feed, onQuit: () => order.push('quit') }),
    )
    await m.send('')
    await new Promise((r) => setTimeout(r, 150))
    m.unmount()
    expect(order).toEqual(['reaped', 'quit'])
  })
})
