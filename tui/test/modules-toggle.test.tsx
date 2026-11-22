/**
 * Flipping a module must reach the live registry.
 *
 * `modules-panel-keys.test.ts` pins the reducer's half: which module the cursor
 * resolves to, and that a refusal is kept rather than dropped. That is only half
 * — the reducer is pure and the registry is live state behind the feed, so the
 * App is what performs the toggle. These tests pin that end:
 *
 *   - the toggle reaches `setModuleEnabled` for the row under the cursor;
 *   - the DIRECTION is read from the feed, not carried in the action, so a
 *     repeated press flips back instead of sending the same value twice;
 *   - a refusal is painted, because a module that will not turn off and a key
 *     that does nothing look identical otherwise.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { App } from '../src/app.js'
import type { Feed } from '../src/feed/feed.js'
import type { ModuleStatus } from '../src/core/registry.js'

const mod = (id: string, over: Partial<ModuleStatus> = {}): ModuleStatus => ({
  id,
  enabled: true,
  required: false,
  ...over,
})

/** Poll the frame until `needle` paints — the panel is effect-driven. */
async function waitFrame(frame: () => string, needle: string, ms = 2000): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (frame().includes(needle)) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`never painted: ${needle}\n---\n${frame()}`)
}

/**
 * A feed whose module set is real and MUTABLE, plus a scripted answer.
 *
 * Mutable because the toggle's direction is read back from the feed: a frozen
 * double would make every press look like the first one.
 */
function moduleFeed(initial: ModuleStatus[], answer?: { ok: boolean; reason?: string }) {
  const calls: { id: string; on: boolean }[] = []
  let modules = [...initial]
  const feed: Feed = {
    subscribe() {
      return () => {}
    },
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    modulesView: () => ({ via: 'manager', reason: '', modules, groups: [] }),
    setModuleEnabled(id, on) {
      calls.push({ id, on })
      if (answer && !answer.ok) return answer
      modules = modules.map((m) => (m.id === id ? { ...m, enabled: on } : m))
      return { ok: true }
    },
  }
  return { feed, calls }
}

/** Open `/modules` and leave the cursor on the first row. */
async function openModules(stdin: { write(s: string): void }, frame: () => string) {
  stdin.write('/modules')
  await new Promise((r) => setTimeout(r, 30))
  stdin.write('\r')
  // The title the overlay paints, not a guess at it: `modules —` would never
  // match and every test here would fail on the harness rather than the feature.
  await waitFrame(frame, 'modules  [active]')
}

describe('the panel flips the module under the cursor', () => {
  it('turns a module off through the feed, and paints the new state', async () => {
    const { feed, calls } = moduleFeed([mod('compaction'), mod('markdown')])
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openModules(stdin, lastFrame)
    stdin.write('\r')
    await waitFrame(lastFrame, 'off')
    const after = lastFrame() ?? ''
    unmount()
    expect(calls).toEqual([{ id: 'compaction', on: false }])
    expect(after).toContain('compaction')
  })

  it('sends the OPPOSITE of the current state on a second press', async () => {
    // The action carries the id, never the direction. If the App computed the
    // direction from anything but the feed's live value, the second press would
    // send `false` again and the module would appear stuck off.
    const { feed, calls } = moduleFeed([mod('compaction')])
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openModules(stdin, lastFrame)
    stdin.write('\r')
    await waitFrame(lastFrame, 'off')
    stdin.write('\r')
    await waitFrame(lastFrame, 'on')
    unmount()
    expect(calls).toEqual([
      { id: 'compaction', on: false },
      { id: 'compaction', on: true },
    ])
  })

  it('moves with the arrow keys before toggling', async () => {
    // The cursor and the row it addresses have to be the same list; a panel that
    // highlighted one row and flipped another would be the worst version of this
    // feature, and it looks completely normal in a screenshot.
    const { feed, calls } = moduleFeed([mod('compaction'), mod('markdown')])
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openModules(stdin, lastFrame)
    stdin.write('\u001B[B') // down arrow, spelled out: a raw ESC byte is invisible in a diff

    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\r')
    await waitFrame(lastFrame, 'off')
    unmount()
    expect(calls).toEqual([{ id: 'markdown', on: false }])
  })

  it('shows the manager’s reason when it refuses', async () => {
    const { feed } = moduleFeed([mod('compaction', { required: true })], {
      ok: false,
      reason: 'compaction is needed by conversation',
    })
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openModules(stdin, lastFrame)
    stdin.write('\r')
    await waitFrame(lastFrame, 'needed by conversation')
    const frame = lastFrame() ?? ''
    unmount()
    // The registry's own words: the reason names the module that needs this one,
    // which is the only part of a refusal the user can act on.
    expect(frame).toContain('needed by conversation')
  })

  it('advertises the keys, so the binding is discoverable', async () => {
    const { feed } = moduleFeed([mod('compaction')])
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openModules(stdin, lastFrame)
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toMatch(/toggle/)
    expect(frame).toMatch(/navigate/)
  })
})
