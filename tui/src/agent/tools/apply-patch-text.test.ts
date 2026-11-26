import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyCodexPatch } from './apply-patch-text.js'

async function workspace(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'waw-apply-patch-'))
}

describe('applyCodexPatch line endings', () => {
  it('matches and preserves CRLF in a CRLF working copy', async () => {
    const root = await workspace()
    const file = join(root, 'note.txt')
    // A Windows checkout: every line ends in CRLF.
    await writeFile(file, 'line1\r\nline2\r\nline3\r\n', 'utf8')

    applyCodexPatch(
      root,
      [
        '*** Begin Patch',
        '*** Update File: note.txt',
        '@@',
        ' line1',
        '-line2',
        '+line2 changed',
        '*** End Patch',
      ].join('\n'),
    )

    const after = await readFile(file, 'utf8')
    // The hunk matched against the LF-normalized copy, and the file stayed CRLF:
    // no whole-file diff from a one-line edit.
    expect(after).toBe('line1\r\nline2 changed\r\nline3\r\n')
  })

  it('keeps LF when the working copy is LF', async () => {
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, 'a\nb\n', 'utf8')

    applyCodexPatch(
      root,
      [
        '*** Begin Patch',
        '*** Update File: note.txt',
        '@@',
        ' a',
        '-b',
        '+B',
        '*** End Patch',
      ].join('\n'),
    )

    expect(await readFile(file, 'utf8')).toBe('a\nB\n')
  })

  it('accepts a patch body that itself arrived with CRLF', async () => {
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, 'a\nb\n', 'utf8')

    applyCodexPatch(
      root,
      [
        '*** Begin Patch',
        '*** Update File: note.txt',
        '@@',
        ' a',
        '-b',
        '+B',
        '*** End Patch',
      ].join('\r\n'),
    )

    expect(await readFile(file, 'utf8')).toBe('a\nB\n')
  })
})
