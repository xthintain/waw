import { describe, expect, it } from 'vitest'
import { MAX_RENDER_LINES, parsePatch } from './diff-parse'

describe('parsePatch', () => {
  it('parses a multi-file unified diff with line numbers', () => {
    const parsed = parsePatch(
      [
        'diff --git a/a.ts b/a.ts',
        '--- a/a.ts',
        '+++ b/a.ts',
        '@@ -1,2 +1,3 @@',
        ' keep',
        '-drop',
        '+add one',
        '+add two',
        '--- a/b.ts',
        '+++ b/b.ts',
        '@@ -4 +4 @@',
        '-old',
        '+new',
      ].join('\n'),
    )
    expect(parsed.files).toHaveLength(2)
    expect(parsed.added).toBe(3)
    expect(parsed.removed).toBe(2)
    expect(parsed.files[0]?.hunks[0]?.lines[1]).toMatchObject({
      kind: 'del',
      text: 'drop',
      oldNo: 2,
    })
    expect(parsed.files[1]?.path).toBe('b.ts')
  })

  it('reads /dev/null as an added file', () => {
    const parsed = parsePatch(
      ['--- /dev/null', '+++ b/new.ts', '@@ -0,0 +1 @@', '+hello'].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({ path: 'new.ts', status: 'added', added: 1 })
  })

  it('reads a Codex patch without line numbers', () => {
    const parsed = parsePatch(
      [
        '*** Begin Patch',
        '*** Update File: src/x.ts',
        '@@',
        ' ctx',
        '-gone',
        '+here',
        '*** End Patch',
      ].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({ path: 'src/x.ts', status: 'updated' })
    expect(parsed.added).toBe(1)
    expect(parsed.removed).toBe(1)
    expect(parsed.files[0]?.hunks[0]?.numbered).toBe(false)
  })

  it('reads a Codex added file written as bare + lines', () => {
    const parsed = parsePatch(
      ['*** Begin Patch', '*** Add File: docs/a.md', '+# A', '+body', '*** End Patch'].join('\n'),
    )
    expect(parsed.files[0]).toMatchObject({ path: 'docs/a.md', status: 'added', added: 2 })
  })

  it('normalizes CRLF and a BOM', () => {
    const bom = String.fromCharCode(0xfeff)
    const parsed = parsePatch(
      `${bom}${['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b'].join('\r\n')}`,
    )
    expect(parsed.files[0]?.path).toBe('x')
    expect(parsed.added).toBe(1)
  })

  it('keeps a deletion whose content starts with --', () => {
    const parsed = parsePatch(
      ['--- a/x.sql', '+++ b/x.sql', '@@ -1 +1 @@', '--- old comment', '+++new'].join('\n'),
    )
    expect(parsed.files).toHaveLength(1)
    expect(parsed.files[0]?.hunks[0]?.lines[0]).toMatchObject({
      kind: 'del',
      text: '-- old comment',
    })
  })

  it('marks binary patches and gives them no hunks', () => {
    const parsed = parsePatch(
      ['--- a/logo.png', '+++ b/logo.png', 'Binary files a/logo.png and b/logo.png differ'].join(
        '\n',
      ),
    )
    expect(parsed.files[0]?.binary).toBe(true)
    expect(parsed.files[0]?.hunks).toHaveLength(0)
  })

  it('notes a missing trailing newline without counting it', () => {
    const parsed = parsePatch(
      ['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+b'].join('\n'),
    )
    expect(parsed.files[0]?.removed).toBe(1)
    expect(parsed.files[0]?.hunks[0]?.lines[0]).toMatchObject({ kind: 'del' })
    expect(parsed.files[0]?.hunks[0]?.lines[1]).toMatchObject({ kind: 'note' })
  })

  it('stops drawing past the render cap but keeps counting', () => {
    const body = Array.from({ length: MAX_RENDER_LINES + 50 }, (_, i) => `+line ${i}`)
    const parsed = parsePatch(['--- a/x', '+++ b/x', '@@ -0,0 +1 @@', ...body].join('\n'))
    expect(parsed.truncated).toBe(true)
    expect(parsed.lineCount).toBe(MAX_RENDER_LINES)
    expect(parsed.added).toBe(MAX_RENDER_LINES + 50)
  })

  it('returns no files for text that is not a patch', () => {
    expect(parsePatch('just some prose').files).toEqual([])
    expect(parsePatch('').files).toEqual([])
  })
})
