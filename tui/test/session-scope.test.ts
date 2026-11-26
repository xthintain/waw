/**
 * The rule that decides which directory a saved session belongs to.
 *
 * Two failure modes are pinned, and they pull in opposite directions:
 *   - a spelling difference (`/a/b/`, `/a/./b`, a symlink) must NOT split one
 *     project into several — that is how a session goes missing;
 *   - a genuinely different directory must NOT be folded into the current one —
 *     that is the isolation the user asked for.
 * The empty root is a third case: it means "the file does not say", and it must
 * never be attributed to wherever the user happens to stand.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalRoot, scopeOf } from '../src/local/session-scope.js'

const made: string[] = []
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-scope-'))
  made.push(dir)
  return dir
}

afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

describe('canonicalRoot', () => {
  it('normalizes the spellings of ONE directory', () => {
    const dir = scratch()
    const base = canonicalRoot(dir)
    expect(canonicalRoot(`${dir}/`)).toBe(base)
    expect(canonicalRoot(`${dir}/.`)).toBe(base)
    expect(canonicalRoot(`${dir}/./`)).toBe(base)
    // A relative path is read against the cwd it is given.
    expect(canonicalRoot('.', dir)).toBe(base)
  })

  // Creating a directory symlink on Windows needs Developer Mode or elevation;
  // the containment rule itself is platform-neutral and covered on POSIX CI.
  it.skipIf(process.platform === 'win32')(
    'resolves a symlink to the directory it points at',
    () => {
      const real = scratch()
      const link = join(scratch(), 'link')
      symlinkSync(real, link)
      expect(canonicalRoot(link)).toBe(canonicalRoot(real))
    },
  )

  it('keeps a resolved path when the directory no longer exists', () => {
    // A project that was moved still has comparable sessions: two records of the
    // same vanished path are the same project.
    const gone = join(scratch(), 'gone')
    // The canonical form lower-cases Windows paths (case-insensitive filesystem).
    expect(canonicalRoot(gone)).toBe(process.platform === 'win32' ? gone.toLowerCase() : gone)
  })

  it('expands ~ to the home directory', () => {
    expect(canonicalRoot('~')).toBe(canonicalRoot(process.env.HOME ?? '~'))
  })

  it('returns an empty string for an empty root rather than guessing', () => {
    expect(canonicalRoot('')).toBe('')
    expect(canonicalRoot('   ')).toBe('')
  })
})

describe('scopeOf', () => {
  it('calls the same directory current, whatever its spelling', () => {
    const dir = scratch()
    expect(scopeOf(dir, dir)).toBe('current')
    expect(scopeOf(`${dir}/`, dir)).toBe('current')
    expect(scopeOf(dir, `${dir}/.`)).toBe('current')
  })

  it('calls a different directory other', () => {
    expect(scopeOf('/some/other/project', '/home/me/project')).toBe('other')
  })

  it('calls a missing root unknown — never the current directory', () => {
    expect(scopeOf('', '/home/me/project')).toBe('unknown')
    expect(scopeOf('   ', '/home/me/project')).toBe('unknown')
  })

  it('calls a RELATIVE root unknown instead of resolving it against the reader', () => {
    // The header stores a string, not the directory it was written from. Two
    // sessions recorded as `project` from different parents are different
    // places, and the reader's cwd is not evidence of either.
    expect(scopeOf('project', process.cwd())).toBe('unknown')
    expect(scopeOf('./project', process.cwd())).toBe('unknown')
  })
})
