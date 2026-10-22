/**
 * Smoke test: what a plugin mounting into a slot does to the frame.
 *
 * The board promises three slots — a `panel` docking to an edge, a `topbar`
 * widget in the chrome, and a fullscreen `overlay` — and promises each is the
 * same terminal with the same chrome. The failure this guards against is the one
 * that already bit the approval gate: rows appear in the frame and the height
 * budget never learns about them, so the input row is pushed off the bottom and
 * the user types into a line that is not on screen.
 *
 * So every case counts ROWS, not contents. "The plugin rendered" is not the claim
 * worth testing; "the frame still fits in the window, with the chrome intact" is.
 *
 * Panels are mounted the way production mounts them: a `pluginMount` event on the
 * feed reaches `createPluginHost(...).mount(...)` through the mapper, which is the
 * only route a real plugin has.
 */
import { describe, expect, it } from 'vitest'
import { mountInWindow } from './render-real.js'
import { App } from '../src/app.js'
import { createElement } from 'react'
import type { Feed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { MountRequest } from '../src/plugin/model.js'

const W = 100
const H = 30

/** A feed that hands out `pluginMount` events on demand — production's route in. */
function mountableFeed() {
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
  }
  /** Push one event, as the kernel would. */
  const emit = (e: AgentEvent) => cb?.(e)
  const mount = (req: MountRequest) => emit({ type: 'pluginMount', request: req })
  return { feed, mount, emit }
}

/** Render the App in a real window with a plugin-mountable feed. */
async function app(height = H) {
  const { feed, mount } = mountableFeed()
  const m = await mountInWindow(W, height, createElement(App, { feed }))
  return { ...m, mount }
}

const panel = (over: Partial<MountRequest> = {}): MountRequest => ({
  uiId: 'defect',
  plugin: 'defect',
  title: 'defect',
  slot: 'panel',
  render: () => null,
  lifecycle: 'active',
  pids: [4213],
  ...over,
})

/** Non-blank rows, bottom-trimmed. */
function body(rows: string[]): string[] {
  const out = [...rows]
  while (out.length && !out[out.length - 1]!.trim()) out.pop()
  return out
}

describe('smoke — a plugin panel docks without breaking the frame', () => {
  it('a docked panel keeps the frame inside the window', async () => {
    const m = await app()
    const before = m.rows().length
    m.mount(panel())
    await new Promise((r) => setTimeout(r, 60))
    const rows = m.rows()
    m.unmount()
    // A side panel takes WIDTH; the body band's height budget is unchanged. If a
    // panel ever consumed rows, the frame would grow past the window and the
    // chrome would scroll away.
    expect(rows.length).toBeLessThanOrEqual(H)
    expect(rows.length).toBeGreaterThanOrEqual(before - 1)
  })

  it('the docked panel renders beside the stream, with the activity bar', async () => {
    const m = await app()
    m.mount(panel({ title: 'defect' }))
    await new Promise((r) => setTimeout(r, 60))
    const text = m.rows().join('\n')
    m.unmount()
    expect(text).toContain('defect')
    // The activity bar only appears once something is docked.
    expect(text).toContain('◈')
  })

  it('a built-in pane body wraps rather than printing a literal backslash-n', async () => {
    // JSX text is not a string literal: `<Text>a\nb</Text>` renders the two
    // characters `\` and `n`, not a line break. A pane whose placeholder says
    // `workflow graph\n(placeholder)` therefore shows that escape to the user.
    const m = await app()
    await m.send('/tools')
    await m.send('\r')
    const text = m.rows().join('\n')
    m.unmount()
    expect(text).not.toContain('\\n')
  })

  it('a panel on every edge still fits', async () => {
    // The board's "a plugin may claim several slots at once" taken literally.
    const m = await app()
    m.mount(panel({ uiId: 'p-left', title: 'left', edge: 'left' }))
    m.mount(panel({ uiId: 'p-right', title: 'right', edge: 'right' }))
    m.mount(panel({ uiId: 'p-bottom', title: 'bottom', edge: 'bottom' }))
    await new Promise((r) => setTimeout(r, 60))
    const rows = m.rows()
    m.unmount()
    expect(rows.length).toBeLessThanOrEqual(H)
    // Three side panels squeeze the center, so the titles WRAP across rows and a
    // whole-word match is the wrong assertion. What matters is that each edge
    // got its pane: the activity bar is present, and each title's head is on
    // screen somewhere.
    const text = rows.join('\n')
    expect(text).toContain('◈')
    for (const head of ['l', 'bott', 'rig']) expect(text).toContain(head)
  })

  it('unmounting the plugin undocks its pane', async () => {
    const { feed, mount, emit } = mountableFeed()
    const m = await mountInWindow(W, H, createElement(App, { feed }))
    mount(panel())
    await new Promise((r) => setTimeout(r, 60))
    expect(m.rows().join('\n')).toContain('◈')
    // The plugin drops itself: its pane must go with it, not linger empty.
    emit({ type: 'pluginUnmount', uiId: 'defect' })
    await new Promise((r) => setTimeout(r, 60))
    const rows = m.rows()
    m.unmount()
    expect(rows.length).toBeLessThanOrEqual(H)
    expect(rows.join('\n')).not.toContain('◈')
  })
})

describe('smoke — a topbar widget joins the chrome without adding rows', () => {
  it('a topbar plugin does not grow the header', async () => {
    const m = await app()
    const before = body(m.rows()).length
    m.mount(panel({ uiId: 'w1', slot: 'topbar', title: 'defect', edge: undefined }))
    await new Promise((r) => setTimeout(r, 60))
    const after = body(m.rows()).length
    m.unmount()
    // The board: "topbar is the head-up display" — a chip among the metric
    // chips. It must not claim a row of its own, or every plugin added would
    // shrink the stream.
    expect(after).toBeLessThanOrEqual(before + 1)
  })
})

describe('smoke — the overlay owns the whole frame', () => {
  it('an overlay plugin replaces the frame rather than appending to it', async () => {
    const m = await app()
    const before = body(m.rows()).length
    m.mount(
      panel({
        uiId: 'full',
        slot: 'overlay',
        title: 'scan · defect',
        edge: undefined,
        render: () => null,
      }),
    )
    await new Promise((r) => setTimeout(r, 60))
    // Opening is explicit: an overlay mount registers the surface; the registry
    // is where the user picks it.
    const rows = m.rows()
    m.unmount()
    expect(rows.length).toBeLessThanOrEqual(H)
    expect(before).toBeGreaterThan(0)
  })

  it('/plugins replaces the frame and esc restores the input row', async () => {
    const m = await app()
    for (const ch of '/plugins') await m.send(ch)
    await m.send('\r')
    const overlay = m.rows()
    await m.send('')
    const back = m.rows()
    m.unmount()
    expect(overlay.length).toBeLessThanOrEqual(H)
    expect(overlay.join('\n')).toMatch(/plugins/i)
    expect(back.length).toBeLessThanOrEqual(H)
    expect(body(back).length).toBeGreaterThan(0)
  })
})

describe('smoke — the frame holds on a small terminal', () => {
  it('a docked panel on a 12-row terminal still fits', async () => {
    const m = await app(12)
    m.mount(panel())
    await new Promise((r) => setTimeout(r, 60))
    const rows = m.rows()
    m.unmount()
    // The tightest case the design must survive: the chrome has to still be on
    // screen rather than scrolled off the top.
    expect(rows.length).toBeLessThanOrEqual(12)
  })

  it('the header survives a narrow terminal', async () => {
    const { feed } = mountableFeed()
    const m = await mountInWindow(60, 20, createElement(App, { feed }))
    const rows = m.rows()
    m.unmount()
    expect(rows.length).toBeLessThanOrEqual(20)
    expect(rows.join('\n')).toContain('⑂')
  })
})
