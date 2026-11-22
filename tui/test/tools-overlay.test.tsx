/**
 * `/tools` is a transient OVERLAY, not a docked pane.
 *
 * It used to dock a right-hand pane — and the pane lives in `layout.json`, so the
 * pane was persisted and the NEXT launch opened on a tool list instead of the
 * welcome card: a slash command that answers a question had rearranged the home
 * screen permanently. Both halves are pinned here, because either one alone would
 * let the bug back in:
 *
 *   - the inventory is drawn as an overlay over the frame, with no pane header;
 *   - nothing is written to the persisted layout the home screen is restored from.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { App } from '../src/app.js'
import { loadLayout } from '../src/store/layout-store.js'
import { strWidth } from '../src/lib/ea-width.js'
import { mountInWindow } from './render-real.js'
import type { Feed } from '../src/feed/feed.js'
import type { ToolEntry } from '../src/input/toolIndex.js'

const COLS = 100
const ROWS = 34

/** Long enough in CJK columns that a mis-sized row has to wrap somewhere. */
const inventory = (): ToolEntry[] => [
  { kind: 'tool', name: 'shell::exec', desc: '执行 pwsh 命令并返回 stdout', state: 'loaded' },
  { kind: 'mcp', name: 'weather', desc: 'stdio · 2 tools', state: 'idle' },
]

function feed(): Feed {
  return {
    subscribe() {
      return () => {}
    },
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    pluginServers: () => [],
    toolInventory: () => inventory(),
  }
}

/** Poll until the painted frame contains `needle`; the overlay is effect-driven. */
async function waitFor(rows: () => string[], needle: string, ms = 2000): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const frame = rows().join('\n')
    if (frame.includes(needle)) return frame
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`never painted: ${needle}\n---\n${rows().join('\n')}`)
}

describe('/tools opens an overlay and leaves the layout alone', () => {
  it('draws the inventory fullscreen, docks nothing, and escapes back home', async () => {
    const t = await mountInWindow(COLS, ROWS, createElement(App, { feed: feed() }))
    try {
      // The home screen before anything is typed: the welcome card, no pane.
      const home = await waitFor(t.rows, 'Changelog')
      expect(home).not.toContain('▐ tools')

      await t.send('/tools')
      await t.send('\r')
      const overlay = await waitFor(t.rows, 'shell::exec')

      // The overlay header, and the inventory itself.
      expect(overlay).toContain('tools')
      expect(overlay).toContain('[loaded]')
      expect(overlay).toContain('weather')
      // Fullscreen: the welcome card is gone, and no PANE header was drawn — the
      // inventory replaces the frame rather than sharing the row with it.
      expect(overlay).not.toContain('Changelog')
      expect(overlay).not.toContain('▐ tools')
      // The inventory is 147 rows in a real session, so it is a cursor list and
      // a searchable one; the footer says both.
      expect(overlay).toContain('navigate')
      expect(overlay).toContain('filter')

      // Nothing is wider than the terminal it is drawn in.
      for (const r of t.rows()) expect(strWidth(r), r).toBeLessThanOrEqual(COLS)

      // THE bug: the pane used to be written to the layout the home screen is
      // restored from. After `/tools` the persisted layout must still be empty.
      expect(loadLayout()?.panes ?? []).toEqual([])

      // esc leaves, and the home screen comes back.
      await t.send('\u001B')
      const back = await waitFor(t.rows, 'Changelog')
      expect(back).not.toContain('[loaded]')
    } finally {
      t.unmount()
    }
  })
})
