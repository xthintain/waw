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
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsMockState = vi.hoisted(() => ({
  onOpen: null as null | ((...args: unknown[]) => Promise<unknown> | undefined),
  onRename: null as null | ((...args: unknown[]) => Promise<unknown> | undefined),
  onReadFile: null as null | ((...args: unknown[]) => Promise<unknown> | undefined),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      const override = fsMockState.onOpen?.(...args)
      return override !== undefined
        ? (override as ReturnType<typeof actual.open>)
        : actual.open(...args)
    },
    rename: (...args: Parameters<typeof actual.rename>) => {
      const override = fsMockState.onRename?.(...args)
      return override !== undefined
        ? (override as ReturnType<typeof actual.rename>)
        : actual.rename(...args)
    },
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const override = fsMockState.onReadFile?.(...args)
      return override !== undefined
        ? (override as ReturnType<typeof actual.readFile>)
        : actual.readFile(...args)
    },
  }
})

import {
  readJsonQuarantining,
  sessionFilePath,
  sessionKey,
  sessionLockPath,
  withLockFile,
  writeJsonAtomic,
} from './session-file.js'

const dirs: string[] = []
afterEach(() => {
  fsMockState.onOpen = null
  fsMockState.onRename = null
  fsMockState.onReadFile = null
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

  it('does not unlink a lockfile replaced by another holder during execution', async () => {
    const dir = tmpDir()
    const lockPath = join(dir, 'owned.lock')

    await withLockFile(lockPath, async () => {
      const current = JSON.parse(readFileSync(lockPath, 'utf8')) as { token?: string }
      expect(typeof current.token).toBe('string')
      expect(current.token!.length).toBeGreaterThan(0)
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: 424242, createdAt: Date.now(), token: 'other-holder' }),
        'utf8',
      )
    })

    expect(existsSync(lockPath)).toBe(true)
    const remaining = JSON.parse(readFileSync(lockPath, 'utf8')) as { token?: string }
    expect(remaining.token).toBe('other-holder')
  })

  it('bounds retries on EPERM/EACCES during stale eviction rename and open without infinite spin', async () => {
    const dir = tmpDir()
    const lockPath = join(dir, 'eperm.lock')
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAt: 0, token: 'old' }), 'utf8')
    const oldTime = new Date(Date.now() - 60_000)
    utimesSync(lockPath, oldTime, oldTime)

    fsMockState.onRename = () => {
      const err = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      return Promise.reject(err)
    }

    const started = performance.now()
    await expect(
      withLockFile(lockPath, async () => 'nope', { staleMs: 1_000, timeoutMs: 80 }),
    ).rejects.toThrow(/超时/)
    expect(performance.now() - started).toBeLessThan(1_000)

    fsMockState.onRename = null
    fsMockState.onOpen = () => {
      const err = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      return Promise.reject(err)
    }

    const openStarted = performance.now()
    await expect(
      withLockFile(lockPath, async () => 'nope', { staleMs: 1_000, timeoutMs: 80 }),
    ).rejects.toThrow(/超时/)
    expect(performance.now() - openStarted).toBeLessThan(1_000)
  })

  it('leaves no .evict.* files after stale lock eviction', async () => {
    const dir = tmpDir()
    const lockPath = join(dir, 'clean.lock')
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, createdAt: 0, token: 'old' }), 'utf8')
    const oldTime = new Date(Date.now() - 60_000)
    utimesSync(lockPath, oldTime, oldTime)

    const result = await withLockFile(
      lockPath,
      async () => {
        const evicts = readdirSync(dir).filter((name) => name.includes('.evict.'))
        expect(evicts).toEqual([])
        return 'ok'
      },
      { staleMs: 1_000, timeoutMs: 1_000 },
    )

    expect(result).toBe('ok')
    expect(existsSync(lockPath)).toBe(false)
  })
})

describe('readJsonQuarantining', () => {
  it('recovers valid JSON written concurrently before quarantine when lockPath is provided', async () => {
    const dir = tmpDir()
    const file = join(dir, 'state.json')
    const lockPath = join(dir, 'state.lock')
    writeFileSync(file, '{"valid": true}', 'utf8')

    let reads = 0
    fsMockState.onReadFile = (path) => {
      if (path === file && reads++ === 0) {
        return Promise.resolve('{truncated')
      }
      return undefined
    }

    const value = await readJsonQuarantining<{ valid: boolean }>(file, { lockPath })
    expect(value).toEqual({ valid: true })
    expect(readdirSync(dir).filter((name) => name.includes('.corrupt-'))).toEqual([])
    expect(existsSync(lockPath)).toBe(false)
  })

  it('quarantines persistently corrupt JSON under the lock', async () => {
    const dir = tmpDir()
    const file = join(dir, 'bad.json')
    const lockPath = join(dir, 'bad.lock')
    writeFileSync(file, '{not-json', 'utf8')

    const value = await readJsonQuarantining(file, { lockPath })
    expect(value).toBeNull()
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(dir).filter((name) => name.startsWith('bad.json.corrupt-'))).toHaveLength(1)
    expect(existsSync(lockPath)).toBe(false)
  })
})
