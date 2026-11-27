import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyCodexPatch } from '../src/business/tools/host/apply-patch-text'

const utf8Bom = (text: string): Buffer =>
  Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
const utf16le = (text: string): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
const utf16be = (text: string): Buffer => {
  const body = Buffer.from(text, 'utf16le')
  body.swap16()
  return Buffer.concat([Buffer.from([0xfe, 0xff]), body])
}

const patch = (name: string): string =>
  ['*** Begin Patch', `*** Update File: ${name}`, '@@', '-old', '+new', '*** End Patch'].join('\n')

function workspaceWith(bytes: Buffer): { root: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), 'waw-patch-enc-'))
  const file = join(root, 'note.txt')
  writeFileSync(file, bytes)
  return { root, file }
}

describe('applyCodexPatch encodings', () => {
  it('keeps the UTF-8 BOM a file already had', () => {
    const { root, file } = workspaceWith(utf8Bom('old\nline\n'))
    applyCodexPatch(root, patch('note.txt'))
    const after = readFileSync(file)
    expect(after.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    expect(after.subarray(3).toString('utf8')).toBe('new\nline\n')
  })

  it('keeps a U+FEFF that follows the BOM (double-BOM file round-trips)', () => {
    // The real BOM is sliced off byte-wise; a second EF BB BF is content. A TextDecoder
    // without ignoreBOM would swallow it and the write-back would silently drop bytes
    // the hunk never touched.
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8Bom('old\nrest\n')])
    const { root, file } = workspaceWith(original)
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

  it('edits a UTF-16LE file in place, BOM and encoding intact', () => {
    const { root, file } = workspaceWith(utf16le('old\nline\n'))
    applyCodexPatch(root, patch('note.txt'))
    const after = readFileSync(file)
    expect(after.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]))
    expect(after.subarray(2).toString('utf16le')).toBe('new\nline\n')
  })

  it('edits a UTF-16BE file in place, BOM and encoding intact', () => {
    const { root, file } = workspaceWith(utf16be('old\nline\n'))
    applyCodexPatch(root, patch('note.txt'))
    const after = readFileSync(file)
    expect(after.subarray(0, 2)).toEqual(Buffer.from([0xfe, 0xff]))
    const body = after.subarray(2)
    body.swap16()
    expect(body.toString('utf16le')).toBe('new\nline\n')
  })

  it('refuses a GB18030 file instead of rewriting it as UTF-8', () => {
    // 中文 in GB18030; read as UTF-8 it would decode to U+FFFD and every
    // non-ASCII byte would be lost on write.
    const original = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\nold\n')])
    const { root, file } = workspaceWith(original)
    expect(() => applyCodexPatch(root, patch('note.txt'))).toThrow(/not UTF-8/)
    expect(readFileSync(file)).toEqual(original)
  })

  it('refuses BOM-less UTF-16 instead of writing NUL-riddled text', () => {
    const original = Buffer.from('old\nline\n', 'utf16le')
    const { root, file } = workspaceWith(original)
    expect(() => applyCodexPatch(root, patch('note.txt'))).toThrow(/NUL bytes/)
    expect(readFileSync(file)).toEqual(original)
  })

  it('names the file in the refusal so the caller knows which one to convert', () => {
    const { root } = workspaceWith(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))
    expect(() => applyCodexPatch(root, patch('note.txt'))).toThrow(/note\.txt: not UTF-8/)
  })
})
