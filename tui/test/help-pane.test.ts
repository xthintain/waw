import { describe, expect, it } from 'vitest'
import { helpMaxOffset, wrapHelpLine, wrapHelpLines } from '../src/plugin/HelpPane.js'

describe('plugin help wrapping', () => {
  it('leaves a line that fits alone', () => {
    expect(wrapHelpLine('api.name', 20)).toEqual(['api.name'])
  })

  it('keeps a blank line as one drawn row', () => {
    expect(wrapHelpLine('', 20)).toEqual([''])
  })

  it('breaks between words and never exceeds the width', () => {
    const lines = wrapHelpLine('the plugin file’s name, without .plugin.mjs', 20)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(20)
    expect(lines.join(' ')).toContain('plugin.mjs')
  })

  it('splits a CJK run by display columns, not bytes', () => {
    // No whitespace to break on; two columns per glyph.
    const lines = wrapHelpLine('插件作者需要知道这个契约的全部内容', 10)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect([...line].length).toBeLessThanOrEqual(5)
  })

  it('wraps a whole document line by line', () => {
    const lines = wrapHelpLines('one\ntwo words here\n', 8)
    expect(lines[0]).toBe('one')
    expect(lines).toContain('two')
    expect(lines.at(-1)).toBe('')
  })

  it('computes the last page offset', () => {
    expect(helpMaxOffset(100, 24)).toBe(76)
    expect(helpMaxOffset(10, 24)).toBe(0)
  })
})
