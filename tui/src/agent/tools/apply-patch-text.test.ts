import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyCodexPatch } from './apply-patch-text.js'

const utf8Bom = (value: string): Buffer =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value, 'utf8')])
const utf16le = (value: string): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, 'utf16le')])
const utf16be = (value: string): Buffer => {
  const body = Buffer.from(value, 'utf16le')
  body.swap16()
  return Buffer.concat([Buffer.from([0xfe, 0xff]), body])
}

const singleLinePatch = (name: string): string =>
  ['*** Begin Patch', `*** Update File: ${name}`, '@@', '-old', '+new', '*** End Patch'].join('\n')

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

describe('applyCodexPatch encodings', () => {
  it('keeps the UTF-8 BOM a file already had', async () => {
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, utf8Bom('old\nline\n'))
    applyCodexPatch(root, singleLinePatch('note.txt'))
    const after = readFileSync(file)
    expect(after.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    expect(after.subarray(3).toString('utf8')).toBe('new\nline\n')
  })

  it('keeps a U+FEFF that follows the BOM (double-BOM file round-trips)', async () => {
    // The real BOM is sliced off byte-wise; a second EF BB BF is content. A TextDecoder
    // without ignoreBOM would swallow it and the write-back would silently drop bytes
    // the hunk never touched.
    const root = await workspace()
    const file = join(root, 'note.txt')
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8Bom('old\nrest\n')])
    await writeFile(file, original)
    applyCodexPatch(
      root,
      [
        '*** Begin Patch',
        '*** Update File: note.txt',
        '@@',
        '-rest',
        '+REST',
        '*** End Patch',
      ].join('\n'),
    )
    expect(readFileSync(file)).toEqual(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8Bom('old\nREST\n')]),
    )
  })

  it('edits a UTF-16LE file in place, BOM and encoding intact', async () => {
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, utf16le('old\nline\n'))
    applyCodexPatch(root, singleLinePatch('note.txt'))
    const after = readFileSync(file)
    expect(after.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]))
    expect(after.subarray(2).toString('utf16le')).toBe('new\nline\n')
  })

  it('edits a UTF-16BE file in place, BOM and encoding intact', async () => {
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, utf16be('old\nline\n'))
    applyCodexPatch(root, singleLinePatch('note.txt'))
    const after = readFileSync(file)
    expect(after.subarray(0, 2)).toEqual(Buffer.from([0xfe, 0xff]))
    const body = after.subarray(2)
    body.swap16()
    expect(body.toString('utf16le')).toBe('new\nline\n')
  })

  it('refuses a GB18030 file instead of rewriting it as UTF-8', async () => {
    // 中文 in GB18030; read as UTF-8 it would decode to U+FFFD and every
    // non-ASCII byte would be lost on write.
    const original = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\nold\n')])
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, original)
    expect(() => applyCodexPatch(root, singleLinePatch('note.txt'))).toThrow(/not UTF-8/)
    expect(readFileSync(file)).toEqual(original)
  })

  it('refuses BOM-less UTF-16 instead of writing NUL-riddled text', async () => {
    const original = Buffer.from('old\nline\n', 'utf16le')
    const root = await workspace()
    const file = join(root, 'note.txt')
    await writeFile(file, original)
    expect(() => applyCodexPatch(root, singleLinePatch('note.txt'))).toThrow(/NUL bytes/)
    expect(readFileSync(file)).toEqual(original)
  })
})
