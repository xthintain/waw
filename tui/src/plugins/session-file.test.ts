import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sessionFilePath, sessionKey } from './session-file.js'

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
  })
})
