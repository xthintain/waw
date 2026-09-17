/**
 * A management key must actually DO something.
 *
 * The reducer's half is pinned in `plugin-registry-keys.test.ts`: it resolves
 * whichever row is under the cursor, records the INTENT, and refuses the rows it
 * cannot act on. That is only half a feature — a pure reducer cannot touch a
 * child process. The App owns the feed, so the App is what performs the op, and
 * these tests pin that end of the wire:
 *
 *   - the op reaches the feed, addressed to the row the cursor was on;
 *   - the list is RE-READ afterwards, which is the only reason a removed row
 *     leaves the screen (the hub drops a removed server from its status map
 *     without announcing it, so no event would ever correct the registry);
 *   - a refusal the hub returns is SHOWN, not swallowed into a rejected promise.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { App } from '../src/app.js'
import type { Feed } from '../src/feed/feed.js'
import type { ServerRow } from '../src/plugin/model.js'

const srv = (over: Partial<ServerRow> = {}): ServerRow => ({
  id: 'weather',
  name: 'weather',
  transport: 'stdio',
  state: 'idle',
  toolCount: 0,
  pids: [],
  enabled: true,
  origin: 'local',
  ...over,
})

/** Poll the frame until `needle` paints — the registry is effect-driven. */
async function waitFrame(frame: () => string, needle: string, ms = 2000): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (frame().includes(needle)) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`never painted: ${needle}\n---\n${frame()}`)
}

/**
 * A feed with a real, MUTABLE plugin list: the op has to be seen to change what
 * the registry reads back, which a frozen double could not show.
 */
function registryFeed(initial: ServerRow[], answer: { ok: boolean; reason?: string }) {
  const calls: { op: string; id: string }[] = []
  let servers = [...initial]
  const feed: Feed = {
    subscribe() {
      return () => {}
    },
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    pluginServers: () => servers,
    async managePlugin(op, id) {
      calls.push({ op, id })
      if (answer.ok) {
        if (op === 'remove') servers = servers.filter((s) => s.id !== id)
        if (op === 'toggle')
          servers = servers.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s))
      }
      return answer
    },
  }
  return { feed, calls }
}

/** Open /plugins on `feed` and land the cursor on the first row. */
async function openRegistry(feed: Feed, stdin: { write(s: string): void }, frame: () => string) {
  stdin.write('/plugins')
  await new Promise((r) => setTimeout(r, 30))
  stdin.write('\r')
  await waitFrame(frame, 'plugins —')
}

describe('the registry acts on the row under the cursor', () => {
  it('sends the toggle to the feed, for the server the cursor is on', async () => {
    const { feed, calls } = registryFeed([srv()], { ok: true })
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    stdin.write('d')
    await waitFrame(lastFrame, 'off')
    unmount()
    expect(calls).toEqual([{ op: 'toggle', id: 'weather' }])
  })

  it('re-reads the list, so a removed server actually leaves the screen', async () => {
    const { feed, calls } = registryFeed([srv()], { ok: true })
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    expect(lastFrame()).toContain('weather')
    stdin.write('x')
    await waitFrame(lastFrame, '(no plugins)')
    // Read the frame BEFORE tearing the renderer down: unmounting clears it, and
    // a post-unmount `not.toContain` would pass on an empty string.
    const after = lastFrame() ?? ''
    unmount()
    expect(calls).toEqual([{ op: 'remove', id: 'weather' }])
    expect(after).not.toContain('weather')
  })

  it('advertises the management keys on the registry screen', async () => {
    // A binding nobody can discover is a binding nobody uses: the footer is the
    // only place the registry's keys are named.
    const { feed } = registryFeed([srv()], { ok: true })
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toMatch(/on\/off/)
    expect(frame).toMatch(/remove/)
    expect(frame).toMatch(/reload/)
  })

  it('advertises the management keys on the registry screen', async () => {
    // A binding nobody can discover is a binding nobody uses: the footer is the
    // only place the registry's keys are named.
    const { feed } = registryFeed([srv()], { ok: true })
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toMatch(/on\/off/)
    expect(frame).toMatch(/remove/)
    expect(frame).toMatch(/reload/)
  })

  it('shows why the hub refused, instead of failing silently', async () => {
    const reason = '"weather" is disabled'
    const { feed } = registryFeed([srv({ enabled: false })], { ok: false, reason })
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    stdin.write('r')
    await waitFrame(lastFrame, reason)
    const after = lastFrame() ?? ''
    unmount()
    expect(after).toContain(reason)
    // The row is untouched: a refusal must not move the list under the cursor.
    expect(after).toContain('weather')
  })
})

describe('adding a server from the registry', () => {
  /** A feed whose declaration lands in the list it reports, as the hub's would. */
  function addingFeed(drafts: unknown[]) {
    let servers: ServerRow[] = []
    const feed: Feed = {
      subscribe() {
        return () => {}
      },
      run() {},
      queue() {},
      respond() {},
      cancel() {},
      pluginServers: () => servers,
      async addPlugin(draft) {
        drafts.push(draft)
        servers = [srv({ id: draft.id, name: draft.name })]
        return { ok: true }
      },
    }
    return feed
  }

  it('shows the grammar while the line is open', async () => {
    // The shape is not guessable, so the prompt states it where it is needed.
    const feed = addingFeed([])
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    stdin.write('a')
    await waitFrame(lastFrame, 'id command')
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toContain('id command')
  })

  it('sends the declaration to the feed and shows the new row', async () => {
    const drafts: unknown[] = []
    const feed = addingFeed(drafts)
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    await openRegistry(feed, stdin, lastFrame)
    stdin.write('a')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('weather npx -y @acme/w')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\r')
    // Wait for the ROW, not for the text: 'weather' is also what was just typed,
    // so waiting on it would match the still-open line and capture the frame in
    // the gap between the commit and the re-read — passing for the wrong reason.
    await waitFrame(lastFrame, 'stdio')
    const frame = lastFrame() ?? ''
    unmount()
    expect(drafts).toEqual([
      {
        id: 'weather',
        name: 'weather',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@acme/w'],
      },
    ])
    expect(frame).toContain('weather')
  })
})
