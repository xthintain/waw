import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

// Load through Node's native ESM loader: Vite's SSR transform leaves a
// `#!` shebang after its import preamble when the script has CRLF line endings
// on Windows, which is a parser error even though the script runs fine.
const { replaceExtrasDir } = createRequire(import.meta.url)('../../scripts/install-extras.mjs') as {
  replaceExtrasDir: (
    extrasDir: string,
    stagingDir: string,
    options?: { fs?: unknown; pid?: number; stamp?: number },
  ) => { hadExisting: boolean; backupDir: string }
}

const roots: string[] = []

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-extras-'))
  roots.push(dir)
  return dir
}

function makeTree(dir: string, file: string, content: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, file), content)
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort cleanup
    }
  }
})

describe('install-extras atomic replacement (F18)', () => {
  it('replaces the extras directory and removes the backup', () => {
    const root = tempRoot()
    const extras = join(root, 'extras')
    const staging = join(root, 'extras.staging')
    makeTree(extras, 'old.txt', 'old')
    makeTree(staging, 'new.txt', 'new')

    const result = replaceExtrasDir(extras, staging, { pid: 42, stamp: 7 })

    expect(result.hadExisting).toBe(true)
    expect(existsSync(staging)).toBe(false)
    expect(existsSync(join(extras, 'new.txt'))).toBe(true)
    expect(readFileSync(join(extras, 'new.txt'), 'utf8')).toBe('new')
    expect(existsSync(join(extras, 'old.txt'))).toBe(false)
    expect(existsSync(result.backupDir)).toBe(false)
  })

  it('rolls back to the old tree when moving staging into place fails', () => {
    const root = tempRoot()
    const extras = join(root, 'extras')
    const staging = join(root, 'extras.staging')
    makeTree(extras, 'old.txt', 'old')
    makeTree(staging, 'new.txt', 'new')

    const fs = {
      existsSync,
      rmSync,
      renameSync(from: string, to: string) {
        if (from === staging) throw new Error('EBUSY: resource busy or locked')
        renameSync(from, to)
      },
    }

    expect(() => replaceExtrasDir(extras, staging, { fs, pid: 1, stamp: 2 })).toThrow(/EBUSY/)
    // Old tree restored in full; new tree was never partially installed.
    expect(readFileSync(join(extras, 'old.txt'), 'utf8')).toBe('old')
    expect(existsSync(join(extras, 'new.txt'))).toBe(false)
    expect(existsSync(staging)).toBe(true)
    expect(existsSync(`${extras}.bak-1-2`)).toBe(false)
  })

  it('leaves the old tree untouched when it cannot even be renamed away', () => {
    const root = tempRoot()
    const extras = join(root, 'extras')
    const staging = join(root, 'extras.staging')
    makeTree(extras, 'old.txt', 'old')
    makeTree(staging, 'new.txt', 'new')

    const fs = {
      existsSync,
      rmSync,
      renameSync() {
        throw new Error('EPERM: directory in use')
      },
    }

    expect(() => replaceExtrasDir(extras, staging, { fs, pid: 1, stamp: 2 })).toThrow(/EPERM/)
    expect(readFileSync(join(extras, 'old.txt'), 'utf8')).toBe('old')
    expect(existsSync(staging)).toBe(true)
  })
})
