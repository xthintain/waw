/**
 * The App's resume wiring — the part that was missing.
 *
 * `loadSession` could read a transcript and the reducer could accept one, but
 * nothing connected them, so both auto-restore and `/resume` were unreachable.
 * These pin the connection: a boot opens the newest session, `/resume` lists,
 * `/resume <id>` opens, and an unknown id says so instead of failing silently.
 *
 * The feed is the seam — a stub stands in for the kernel so the test drives the
 * App alone, with no filesystem and no model.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { App } from '../src/app.js'
import type { Feed } from '../src/feed/feed.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms))

const SAVED: StreamBlock[] = [
  { kind: 'user', text: 'RESTORED-QUESTION' },
  { kind: 'text', text: 'RESTORED-ANSWER' },
]

function stubFeed(over: Partial<Feed> = {}): Feed {
  return {
    subscribe: () => () => {},
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    sessions: async () => [
      { id: 's-new', title: 'newest', createdAt: 2, updatedAt: 2000, workspaceRoot: '/w' },
      { id: 's-old', title: 'older', createdAt: 1, updatedAt: 1000, workspaceRoot: '/w' },
    ],
    session: async (id) => (id === 's-new' ? { blocks: SAVED, title: 'newest' } : null),
    ...over,
  }
}

/** Wait until `needle` shows up on screen (effects are async). */
async function until(frame: () => string, needle: string, ms = 1500): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (frame().includes(needle)) return true
    await wait(25)
  }
  return false
}

describe('App — auto-restore on boot', () => {
  it('opens the most recent session instead of the welcome panel', async () => {
    const { lastFrame, unmount } = render(<App feed={stubFeed()} />)
    const ok = await until(lastFrame, 'RESTORED-ANSWER')
    const f = lastFrame()
    unmount()
    expect(ok).toBe(true)
    expect(f).toContain('RESTORED-QUESTION')
    // The welcome panel must be gone: the restored transcript replaces it.
    expect(f).not.toContain('Changelog')
  })

  it('shows the welcome panel when there is nothing to restore', async () => {
    const feed = stubFeed({ sessions: async () => [] })
    const { lastFrame, unmount } = render(<App feed={feed} />)
    await wait(200)
    const f = lastFrame()
    unmount()
    expect(f).toContain('Changelog')
  })

  it('boots normally when the feed offers no session seam', async () => {
    const feed = stubFeed({ sessions: undefined, session: undefined })
    const { lastFrame, unmount } = render(<App feed={feed} />)
    await wait(150)
    const f = lastFrame()
    unmount()
    expect(f).toContain('Changelog')
  })
})

describe('App — /resume', () => {
  const submit = async (stdin: { write: (s: string) => void }, text: string) => {
    stdin.write(text)
    await wait(40)
    stdin.write('\r')
    await wait(80)
  }

  it('lists the saved sessions when given no id', async () => {
    const { lastFrame, stdin, unmount } = render(<App feed={stubFeed()} />)
    await until(lastFrame, 'RESTORED-ANSWER')
    await submit(stdin, '/resume')
    const ok = await until(lastFrame, 's-old')
    const f = lastFrame()
    unmount()
    expect(ok).toBe(true)
    expect(f).toContain('s-new')
    expect(f).toContain('older')
  })

  it('keeps each session on its own row', async () => {
    // The entries must not fuse. Consecutive `text` blocks coalesce (right for
    // streaming deltas), so dispatching one block per session would run every id
    // and title together on a single line. Asserted on the ROW COUNT: a fused
    // list renders fewer rows than there are sessions, whatever it says.
    const { lastFrame, stdin, unmount } = render(<App feed={stubFeed()} />)
    await until(lastFrame, 'RESTORED-ANSWER')
    await submit(stdin, '/resume')
    await until(lastFrame, 's-old')
    const rows = (lastFrame() ?? '').split('\n')
    unmount()
    const listRows = rows.filter((l) => l.includes('s-new') || l.includes('s-old'))
    expect(listRows).toHaveLength(2)
    // Each row holds exactly one session — neither carries both ids.
    expect(listRows.filter((l) => l.includes('s-new') && l.includes('s-old'))).toHaveLength(0)
  })

  it('opens the session named by an id', async () => {
    const feed = stubFeed({ sessions: async () => [] })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume s-new')
    const ok = await until(lastFrame, 'RESTORED-ANSWER')
    unmount()
    expect(ok).toBe(true)
  })

  it('says so when the id is unknown, rather than doing nothing', async () => {
    const feed = stubFeed({ sessions: async () => [] })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume nope')
    const ok = await until(lastFrame, 'no session')
    unmount()
    expect(ok).toBe(true)
  })
})
