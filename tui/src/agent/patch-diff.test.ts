import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_DIFF_BYTES, patchDiffOf } from './patch-diff.js'

const UNIFIED = ['--- a/src/x.ts', '+++ b/src/x.ts', '@@ -1,2 +1,2 @@', '-a', '+b', ' c'].join('\n')

describe('patchDiffOf', () => {
  it('ignores tools that carry no patch', () => {
    expect(patchDiffOf('shell::exec', { command: 'ls' })).toEqual({})
    expect(patchDiffOf('fs::write_file', { path: 'a', patch: UNIFIED })).toEqual({})
  })

  it('returns the patch of an apply-patch call', () => {
    expect(patchDiffOf('cmd::apply_patch', { patch: UNIFIED })).toEqual({ diff: UNIFIED })
  })

  it('accepts the diff alias and normalizes literal \\n escapes', () => {
    const glued = UNIFIED.replace(/\n/g, '\\n')
    expect(patchDiffOf('fs::apply_patch', { diff: glued })).toEqual({ diff: UNIFIED })
  })

  it('normalizes CRLF and a leading BOM', () => {
    const bom = String.fromCharCode(0xfeff)
    expect(
      patchDiffOf('cmd::apply_patch', { patch: `${bom}${UNIFIED}`.replace(/\n/g, '\r\n') }),
    ).toEqual({
      diff: UNIFIED,
    })
  })

  it('returns nothing for an empty or whitespace-only patch', () => {
    expect(patchDiffOf('cmd::apply_patch', {})).toEqual({})
    expect(patchDiffOf('cmd::apply_patch', { patch: '  \n\n' })).toEqual({})
    expect(patchDiffOf('cmd::apply_patch', { patch: 42 })).toEqual({})
    expect(patchDiffOf('cmd::apply_patch', null)).toEqual({})
  })

  it('keeps a patch that fits exactly', () => {
    const line = `${'a'.repeat(63)}\n`
    const patch = line.repeat(MAX_BLOCK_DIFF_BYTES / line.length)
    expect(Buffer.byteLength(patch, 'utf8')).toBe(MAX_BLOCK_DIFF_BYTES)
    expect(patchDiffOf('cmd::apply_patch', { patch })).toEqual({ diff: patch })
  })

  it('truncates a larger patch at a line boundary', () => {
    const patch = `${'+some added line\n'.repeat(MAX_BLOCK_DIFF_BYTES / 10)}`
    const out = patchDiffOf('cmd::apply_patch', { patch })
    expect(out.diffTruncated).toBe(true)
    expect(Buffer.byteLength(out.diff!, 'utf8')).toBeLessThanOrEqual(MAX_BLOCK_DIFF_BYTES)
    expect(out.diff!.endsWith('\n')).toBe(true)
    expect(patch.startsWith(out.diff!)).toBe(true)
  })

  it('never splits a multi-byte character when truncating', () => {
    const patch = `+${'中'.repeat(MAX_BLOCK_DIFF_BYTES)}`
    const out = patchDiffOf('cmd::apply_patch', { patch })
    expect(out.diffTruncated).toBe(true)
    expect(Buffer.byteLength(out.diff!, 'utf8')).toBeLessThanOrEqual(MAX_BLOCK_DIFF_BYTES)
    expect(out.diff!).not.toContain('�')
  })

  it('passes a Codex-style patch through unchanged', () => {
    const codex = [
      '*** Begin Patch',
      '*** Update File: src/x.ts',
      '@@',
      '-a',
      '+b',
      '*** End Patch',
    ].join('\n')
    expect(patchDiffOf('cmd::apply_patch', { patch: codex })).toEqual({ diff: codex })
  })
})
