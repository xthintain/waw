import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  sessionFilePath,
  sessionKey,
  sessionLockPath,
  withLockFile,
  writeJsonAtomic,
} from './session-file.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-session-file-'))
  dirs.push(dir)
  return dir
}

describe('sessionFilePath', () => {
  it('builds the .waw state file inside the workspace', () => {
    const root = tmpDir()
    expect(sessionFilePath(root, 'plans', 's1')).toBe(join(root, '.waw', 'plans', 's1.json'))
    expect(sessionKey('bad/id')).toBe('current')
  })

  it('rejects unsafe state directory names', () => {
    const root = tmpDir()
    for (const dir of ['', '.', '..', '../escape', 'a/b', 'foo.', 'CON']) {
      expect(() => sessionFilePath(root, dir, 's1'), dir).toThrow()
    }
  })

  it('rejects a .waw directory symlinked outside the workspace', () => {
    const base = tmpDir()
    const root = join(base, 'ws')
    const outside = join(base, 'outside')
    mkdirSync(root)
    mkdirSync(outside)
    symlinkSync(outside, join(root, '.waw'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => sessionFilePath(root, 'plans', 's1')).toThrow()
    expect(() => sessionLockPath(root, 'plans', 's1')).toThrow()
  })

  it('builds the .waw lockfile path inside the workspace', () => {
    const root = tmpDir()
    expect(sessionLockPath(root, 'plans', 's1')).toBe(join(root, '.waw', 'plans', 's1.lock'))
    expect(sessionLockPath(root, 'plans', 'bad/id')).toBe(
      join(root, '.waw', 'plans', 'current.lock'),
    )
    expect(() => sessionLockPath(root, '../escape', 's1')).toThrow()
  })
})

describe('writeJsonAtomic', () => {
  it('handles concurrent writes with unique temp files and leaves no .tmp siblings', async () => {
    const dir = tmpDir()
    const target = join(dir, 'state.json')
    const results = await Promise.all(
      Array.from({ length: 16 }, (_, i) => writeJsonAtomic(target, { seq: i })),
    )
    expect(results).toHaveLength(16)
    const names = readdirSync(dir)
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
    const parsed = JSON.parse(readFileSync(target, 'utf8')) as { seq: number }
    expect(parsed.seq).toBeGreaterThanOrEqual(0)
    expect(parsed.seq).toBeLessThan(16)
  })
})

describe('withLockFile', () => {
  it('serializes concurrent callers and removes the lockfile afterward', async () => {
    const dir = tmpDir()
    const lockPath = join(dir, 'plans', 's1.lock')
    let active = 0
    let maxActive = 0
    let completed = 0

    await Promise.all(
      Array.from({ length: 6 }, () =>
        withLockFile(lockPath, async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await new Promise((resolve) => setTimeout(resolve, 15))
          completed += 1
          active -= 1
        }),
      ),
    )

    expect(maxActive).toBe(1)
    expect(completed).toBe(6)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('evicts a stale lockfile and executes the critical section', async () => {
    const dir = tmpDir()
    const lockPath = join(dir, 'stale.lock')
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAt: 0 }), 'utf8')
    const oldTime = new Date(Date.now() - 60_000)
    utimesSync(lockPath, oldTime, oldTime)

    const result = await withLockFile(lockPath, async () => 'acquired', {
      staleMs: 1_000,
      timeoutMs: 2_000,
    })

    expect(result).toBe('acquired')
    expect(existsSync(lockPath)).toBe(false)
  })

  it('times out when a fresh lockfile remains held', async () => {
    const dir = tmpDir()
    const lockPath = join(dir, 'held.lock')
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), 'utf8')

    await expect(
      withLockFile(lockPath, async () => 'should-not-run', {
        staleMs: 60_000,
        timeoutMs: 100,
      }),
    ).rejects.toThrow(/超时/)
    expect(existsSync(lockPath)).toBe(true)
  })
})
