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
    const rows = (lastFrame() ?? '').split('\n')
    unmount()
    const listRows = rows.filter((l) => l.includes('s-new') || l.includes('s-old'))
    expect(listRows).toHaveLength(2)
    expect(listRows.filter((l) => l.includes('s-new') && l.includes('s-old'))).toHaveLength(0)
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
    await key(stdin, '\u001B') // esc
    await wait(150)
    const f = lastFrame()
    unmount()
    expect(f).not.toContain('this directory')
    expect(f).not.toContain('RESTORED-ANSWER')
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
})
