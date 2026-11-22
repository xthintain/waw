/**
 * A patch knows what it changed, per file.
 *
 * These cases are the ones the old name-based heuristic got wrong: a patch
 * touching several files (it saw the first header only), a deleted file (the
 * count is not in the patch at all), and a hunk line whose content begins with
 * `--`/`++` (it looked like a header).
 */
import { describe, expect, it } from 'vitest'
import { parsePatchFileEdits } from './patch-edits.js'

describe('unified diff', () => {
  it('gives every file its own delta', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,2 @@',
      ' keep',
      '+added',
      'diff --git a/src/gone.ts b/src/gone.ts',
      '--- a/src/gone.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-x',
      '-y',
      '',
    ].join('\n')

    expect(parsePatchFileEdits(patch)).toEqual([
      { path: 'src/a.ts', added: 1, removed: 0 },
      { path: 'src/gone.ts', added: 0, removed: 2 },
    ])
  })

  it('counts a hunk line whose content starts with -- or ++', () => {
    const patch = [
      'diff --git a/notes.md b/notes.md',
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -1,3 +1,3 @@',
      ' keep',
      '--- old rule',
      '+++ new rule',
      ' tail',
      '',
    ].join('\n')

    expect(parsePatchFileEdits(patch)).toEqual([{ path: 'notes.md', added: 1, removed: 1 }])
  })

  it('follows a rename to its new path', () => {
    const patch = [
      'diff --git a/old.ts b/new.ts',
      'similarity index 80%',
      'rename from old.ts',
      'rename to new.ts',
      '--- a/old.ts',
      '+++ b/new.ts',
      '@@ -1,2 +1,2 @@',
      ' same',
      '-old',
      '+new',
      '',
    ].join('\n')

    expect(parsePatchFileEdits(patch)).toEqual([{ path: 'new.ts', added: 1, removed: 1 }])
  })

  it('reads a new file out of /dev/null', () => {
    const patch = ['--- /dev/null', '+++ b/new.txt', '@@ -0,0 +1,2 @@', '+a', '+b', ''].join('\n')

    expect(parsePatchFileEdits(patch)).toEqual([{ path: 'new.txt', added: 2, removed: 0 }])
  })

  it('keeps a path with spaces intact', () => {
    const patch = [
      'diff --git a/docs/user guide.md b/docs/user guide.md',
      '--- a/docs/user guide.md',
      '+++ b/docs/user guide.md',
      '@@ -1,1 +1,1 @@',
      '-before',
      '+after',
      '',
    ].join('\n')

    expect(parsePatchFileEdits(patch)).toEqual([
      { path: 'docs/user guide.md', added: 1, removed: 1 },
    ])
  })
})

describe('codex patch', () => {
  it('counts add and update sections, and cannot count a delete', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: docs/a.md',
      '+# Title',
      '+body',
      '*** Update File: src/b.ts',
      '@@',
      '-old',
      '+new',
      '+extra',
      '*** Delete File: tmp/c.txt',
      '*** End Patch',
      '',
    ].join('\n')

    expect(parsePatchFileEdits(patch)).toEqual([
      { path: 'docs/a.md', added: 2, removed: 0 },
      { path: 'src/b.ts', added: 2, removed: 1 },
      { path: 'tmp/c.txt', added: 0, removed: 0, unknown: true },
    ])
  })
})

describe('empty input', () => {
  it('reports nothing rather than a zero row', () => {
    expect(parsePatchFileEdits('')).toEqual([])
    expect(parsePatchFileEdits('   \n')).toEqual([])
  })
})
