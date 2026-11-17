/**
 * The App's resume wiring — the part that was missing.
 *
 * `loadSession` could read a transcript and the reducer could accept one, but
 * nothing connected them, so `/resume` was unreachable. These pin the
 * connection: boot stays a NEW conversation, `/resume` opens a picker you can
 * drive with the keys, `/resume <id>` opens directly, and an unknown id says so
 * instead of failing silently.
 *
 * The feed is the seam — a stub stands in for the kernel so the test drives the
 * App alone, with no filesystem and no model.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { App } from '../src/app.js'
import { resolveWorkspaceRoot } from '../src/config/index.js'
import type { Feed } from '../src/feed/feed.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms))

const SAVED: StreamBlock[] = [
  { kind: 'user', text: 'RESTORED-QUESTION' },
  { kind: 'text', text: 'RESTORED-ANSWER' },
]

/** The directory the picker will compare every row against. */
const ROOT = resolveWorkspaceRoot()

function stubFeed(over: Partial<Feed> = {}): Feed {
  return {
    subscribe: () => () => {},
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    sessions: async () => [
      { id: 's-new', title: 'newest', createdAt: 2, updatedAt: 2000, workspaceRoot: ROOT },
      { id: 's-old', title: 'older', createdAt: 1, updatedAt: 1000, workspaceRoot: ROOT },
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

describe('App — boot starts a NEW conversation', () => {
  it('shows the welcome panel even when sessions exist', async () => {
    // A saved transcript must NOT open itself. Boot is a fresh conversation;
    // reaching an old one is a deliberate act (`/resume`), never a side effect
    // of starting the CLI — otherwise yesterday's turn is what you are greeted
    // with, and a stale conversation masquerades as the current one.
    const { lastFrame, unmount } = render(<App feed={stubFeed()} />)
    await wait(300)
    const f = lastFrame()
    unmount()
    expect(f).toContain('Changelog')
    expect(f).not.toContain('RESTORED-ANSWER')
  })

  it('offers an empty transcript to type into', async () => {
    const { lastFrame, stdin, unmount } = render(<App feed={stubFeed()} />)
    await wait(200)
    stdin.write('a fresh question')
    await wait(60)
    const f = lastFrame()
    unmount()
    expect(f).toContain('a fresh question')
    // Nothing restored behind it.
    expect(f).not.toContain('RESTORED-ANSWER')
  })
})

describe('App — /resume opens a picker you can operate', () => {
  const submit = async (stdin: { write: (s: string) => void }, text: string) => {
    stdin.write(text)
    await wait(40)
    stdin.write('\r')
    await wait(80)
  }
  const key = async (stdin: { write: (s: string) => void }, seq: string) => {
    stdin.write(seq)
    await wait(60)
  }

  it('lists the saved sessions of this directory', async () => {
    const { lastFrame, stdin, unmount } = render(<App feed={stubFeed()} />)
    await wait(150)
    await submit(stdin, '/resume')
    const ok = await until(lastFrame, 'older')
    const f = lastFrame()
    unmount()
    expect(ok).toBe(true)
    // The fullscreen picker, grouped by directory — not transcript lines that
    // only looked like a list.
    expect(f).toContain('resume')
    expect(f).toContain('this directory')
    expect(f).toContain('newest')
  })

  it('keeps each session on its own row', async () => {
    // The entries must not fuse into one line: that was the reason the old
    // transcript list was one block, and the picker must not regress it.
    const { lastFrame, stdin, unmount } = render(<App feed={stubFeed()} />)
    await wait(150)
    await submit(stdin, '/resume')
    await until(lastFrame, 'older')
    const frame = lastFrame() ?? ''
    const rows = frame.split('\n')
    unmount()
    const listRows = rows.filter((l) => l.includes('s-new') || l.includes('s-old'))
    expect(listRows).toHaveLength(2)
    expect(listRows.filter((l) => l.includes('s-new') && l.includes('s-old'))).toHaveLength(0)
    // Only the picker produces these; the old transcript list had neither.
    expect(frame).toContain('this directory')
    expect(frame).not.toContain('recent sessions')
  })

  it('opens the row under the cursor with ↓ and enter — no id typing', async () => {
    // The row order is newest first, so ↓ moves from `s-new` to `s-old`.
    const opened: string[] = []
    const feed = stubFeed({
      session: async (id) => {
        opened.push(id)
        return { blocks: SAVED, title: id }
      },
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    await until(lastFrame, 'older')
    await key(stdin, '\u001B[B') // down
    stdin.write('\r')
    const ok = await until(lastFrame, 'RESTORED-ANSWER')
    unmount()
    expect(ok).toBe(true)
    expect(opened).toEqual(['s-old'])
  })

  it('closes on esc and opens nothing', async () => {
    const opened: string[] = []
    const feed = stubFeed({
      session: async (id) => {
        opened.push(id)
        return { blocks: SAVED, title: id }
      },
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    await until(lastFrame, 'older')
    // Assert the picker is actually UP before Esc: a test that only checks for
    // its absence afterwards passes even if the surface never opened.
    expect(lastFrame()).toContain('this directory')
    await key(stdin, '\u001B') // esc
    await wait(150)
    const f = lastFrame()
    unmount()
    expect(f).not.toContain('this directory')
    expect(f).not.toContain('RESTORED-ANSWER')
    // Back to the normal frame, not merely "not the picker".
    expect(f).toContain('enter send')
    expect(opened).toEqual([])
  })

  it('hides other directories until `a`, then lists them under their own heading', async () => {
    const feed = stubFeed({
      sessions: async () => [
        { id: 's-new', title: 'newest', createdAt: 2, updatedAt: 2000, workspaceRoot: ROOT },
        {
          id: 's-far',
          title: 'ANOTHER-PROJECT',
          createdAt: 1,
          updatedAt: 1000,
          workspaceRoot: '/some/other/project',
        },
      ],
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    await until(lastFrame, 'newest')
    const before = lastFrame() ?? ''
    await key(stdin, 'a')
    const shown = await until(lastFrame, 'ANOTHER-PROJECT')
    const after = lastFrame()
    unmount()
    expect(before).not.toContain('ANOTHER-PROJECT')
    expect(shown).toBe(true)
    expect(after).toContain('other directories')
  })

  it('gives sessions with no recorded directory their own group, not this one', async () => {
    const feed = stubFeed({
      sessions: async () => [
        { id: 's-new', title: 'newest', createdAt: 2, updatedAt: 2000, workspaceRoot: ROOT },
        { id: 's-void', title: 'LEGACY', createdAt: 1, updatedAt: 1000, workspaceRoot: '' },
      ],
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    const ok = await until(lastFrame, 'LEGACY')
    const f = lastFrame()
    unmount()
    expect(ok).toBe(true)
    expect(f).toContain('unknown directory')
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

  it('says there is nothing to resume instead of showing an empty frame', async () => {
    const feed = stubFeed({ sessions: async () => [] })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    const ok = await until(lastFrame, 'no saved sessions')
    unmount()
    expect(ok).toBe(true)
  })

  it('explains that this directory is empty when every session is elsewhere', async () => {
    // The list is not empty — the SCOPE is. Saying "no saved sessions" would be
    // a lie, and the user would not know the `a` key existed.
    const feed = stubFeed({
      sessions: async () => [
        {
          id: 's-far',
          title: 'ELSEWHERE',
          createdAt: 1,
          updatedAt: 1000,
          workspaceRoot: '/some/other/project',
        },
      ],
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    const hint = await until(lastFrame, 'press a for all directories')
    expect(hint).toBe(true)
    await key(stdin, 'a')
    const shown = await until(lastFrame, 'ELSEWHERE')
    unmount()
    expect(shown).toBe(true)
  })

  it('answers a failed list read instead of hanging on “reading sessions…”', async () => {
    const feed = stubFeed({
      sessions: async () => {
        throw new Error('meta.sqlite is locked')
      },
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    const ok = await until(lastFrame, 'no saved sessions')
    const f = lastFrame() ?? ''
    unmount()
    expect(ok).toBe(true)
    expect(f).not.toContain('reading sessions')
  })

  it('refuses to resume while the feed reports a live run, whichever view state says', async () => {
    // `agentState` is a VIEW: `/help` or `/tools` typed during a turn rewrites
    // it to 'done'. The feed knows what is actually running, so the guard asks
    // it rather than the banner.
    const feed = stubFeed({
      liveRuns: async () => [
        { sessionId: 's-live', run: { live: true, status: 'running' as const } },
      ],
    })
    const { lastFrame, stdin, unmount } = render(<App feed={feed} />)
    await wait(150)
    await submit(stdin, '/resume')
    const ok = await until(lastFrame, 'unavailable while a turn is running')
    const f = lastFrame() ?? ''
    unmount()
    expect(ok).toBe(true)
    expect(f).not.toContain('this directory')
  })
})
