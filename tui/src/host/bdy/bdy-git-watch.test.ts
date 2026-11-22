import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { FSWatcher } from 'node:fs'
import { GitWatcher } from './bdy-git-watch.js'

type FakeDir = { dir: string; emit: (filename: string | null) => void; closed: boolean }

function fakeWatch(): {
  dirs: FakeDir[]
  watchDir: (dir: string, onChange: (filename: string | null) => void) => FSWatcher
} {
  const dirs: FakeDir[] = []
  return {
    dirs,
    watchDir: (dir, onChange) => {
      const entry: FakeDir = { dir, emit: onChange, closed: false }
      dirs.push(entry)
      return { close: () => (entry.closed = true) } as unknown as FSWatcher
    },
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('GitWatcher', () => {
  it('watches the queues, .git and refs/heads once per root', () => {
    const { dirs, watchDir } = fakeWatch()
    const watcher = new GitWatcher({
      sync: async () => ({ changed: false }),
      publish: () => {},
      watchDir,
    })

    watcher.ensure('/tmp/p')
    watcher.ensure('/tmp/p')

    expect(dirs.map((entry) => entry.dir)).toEqual([
      join('/tmp/p', '.bdynd'),
      join('/tmp/p', '.git'),
      join('/tmp/p', '.git', 'refs', 'heads'),
    ])
  })

  it('debounces a burst into one sync and publishes only when the tree grew', async () => {
    const { dirs, watchDir } = fakeWatch()
    const sync = vi.fn(async () => ({ changed: true }))
    const publish = vi.fn()
    const watcher = new GitWatcher({ sync, publish, watchDir, debounceMs: 5 })
    watcher.ensure('/tmp/p')
    const git = dirs.find((entry) => entry.dir.endsWith('.git')) as FakeDir

    git.emit('COMMIT_EDITMSG')
    git.emit('index')
    git.emit(null)
    await wait(30)

    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync).toHaveBeenCalledWith('/tmp/p')
    expect(publish).toHaveBeenCalledWith({
      type: 'tree_changed',
      root: '/tmp/p',
      reason: 'git',
    })
  })

  it('ignores .bdynd writes that are not the hook queues', async () => {
    const { dirs, watchDir } = fakeWatch()
    const sync = vi.fn(async () => ({ changed: false }))
    const watcher = new GitWatcher({ sync, publish: () => {}, watchDir, debounceMs: 5 })
    watcher.ensure('/tmp/p')
    const bdynd = dirs.find((entry) => entry.dir.endsWith('.bdynd')) as FakeDir

    bdynd.emit('timeline')
    bdynd.emit('index.json')
    await wait(30)
    expect(sync).not.toHaveBeenCalled()

    bdynd.emit('git-events.tsv')
    await wait(30)
    expect(sync).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed sync off the event channel', async () => {
    const { dirs, watchDir } = fakeWatch()
    const publish = vi.fn()
    const log = vi.fn()
    const watcher = new GitWatcher({
      sync: async () => {
        throw new Error('child gone')
      },
      publish,
      log,
      watchDir,
      debounceMs: 5,
    })
    watcher.ensure('/tmp/p')

    dirs[1]?.emit('index')
    await wait(30)

    expect(publish).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('child gone'))
  })

  it('runs one sync at a time and re-runs once for a change seen mid-flight', async () => {
    const { dirs, watchDir } = fakeWatch()
    let release: () => void = () => undefined
    const sync = vi.fn(
      () =>
        new Promise<{ changed: boolean }>((resolve) => {
          release = () => resolve({ changed: false })
        }),
    )
    const watcher = new GitWatcher({ sync, publish: () => {}, watchDir, debounceMs: 5 })
    watcher.ensure('/tmp/p')
    const git = dirs[1] as FakeDir

    git.emit('index')
    await wait(20)
    expect(sync).toHaveBeenCalledTimes(1)

    git.emit('index')
    await wait(20)
    expect(sync).toHaveBeenCalledTimes(1)

    release()
    await wait(20)
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it('retries a directory that did not exist on the first ensure', () => {
    const dirs: string[] = []
    let attempts = 0
    const watcher = new GitWatcher({
      sync: async () => ({ changed: false }),
      publish: () => {},
      watchDir: (dir) => {
        attempts += 1
        if (dir.endsWith('.bdynd') && attempts === 1) return null
        dirs.push(dir)
        return { close: () => undefined } as unknown as FSWatcher
      },
    })

    watcher.ensure('/tmp/p')
    expect(dirs).not.toContain(join('/tmp/p', '.bdynd'))

    watcher.ensure('/tmp/p')
    expect(dirs.filter((dir) => dir === join('/tmp/p', '.bdynd'))).toHaveLength(1)
    expect(dirs).toHaveLength(3)
  })

  it('closes every handle and forgets the root', () => {
    const { dirs, watchDir } = fakeWatch()
    const watcher = new GitWatcher({
      sync: async () => ({ changed: false }),
      publish: () => {},
      watchDir,
    })
    watcher.ensure('/tmp/p')

    watcher.close()

    expect(dirs.every((entry) => entry.closed)).toBe(true)
  })
})
