import { describe, expect, it } from 'vitest'
import { DEFAULT_READ_RANGE_LINES, sliceReadFileContent } from './read-file-slice.js'

describe('sliceReadFileContent', () => {
  it('returns plain whole content when no range or lineNumbers requested and within byte cap', () => {
    const out = sliceReadFileContent('alpha\nbeta\n', {})
    expect(out).toEqual({ content: 'alpha\nbeta\n' })
  })

  it('slices 1-based inclusive startLine..endLine with line numbers by default', () => {
    const out = sliceReadFileContent('one\ntwo\nthree\nfour\nfive\n', {
      startLine: 2,
      endLine: 4,
    })
    expect(out).toEqual({
      content: '2: two\n3: three\n4: four',
      totalLines: 5,
      startLine: 2,
      endLine: 4,
    })
  })

  it('respects lineNumbers=false on a ranged read and lineNumbers=true on a full read', () => {
    const ranged = sliceReadFileContent('a\r\nb\r\nc\r\n', {
      startLine: 1,
      endLine: 2,
      lineNumbers: false,
    })
    expect(ranged).toEqual({
      content: 'a\nb',
      totalLines: 3,
      startLine: 1,
      endLine: 2,
    })

    const fullNumbered = sliceReadFileContent('a\nb', { lineNumbers: true })
    expect(fullNumbered).toEqual({
      content: '1: a\n2: b',
      totalLines: 2,
      startLine: 1,
      endLine: 2,
    })
  })

  it('defaults endLine to a 200-line window when only startLine is given', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `L${i + 1}`).join('\n')
    const out = sliceReadFileContent(lines, { startLine: 10 })
    expect(out.totalLines).toBe(300)
    expect(out.startLine).toBe(10)
    expect(out.endLine).toBe(10 + DEFAULT_READ_RANGE_LINES - 1)
    expect(out.content.split('\n')[0]).toBe('10: L10')
    expect(out.content.split('\n').at(-1)).toBe(`${10 + DEFAULT_READ_RANGE_LINES - 1}: L209`)
  })

  it('handles empty files and out-of-range startLine cleanly', () => {
    expect(sliceReadFileContent('', { startLine: 1 })).toEqual({
      content: '',
      totalLines: 0,
      startLine: 0,
      endLine: 0,
    })
    expect(sliceReadFileContent('a\nb\n', { startLine: 10 })).toEqual({
      content: '',
      totalLines: 2,
      startLine: 10,
      endLine: 2,
    })
  })

  it('truncates cleanly on UTF-8 byte budget without splitting multibyte characters', () => {
    const out = sliceReadFileContent('第一行内容\n第二行内容\n第三行内容\n', {}, 20)
    expect(out.truncated).toBe(true)
    expect(out.totalLines).toBe(3)
    expect(out.startLine).toBe(1)
    expect(out.endLine).toBe(1)
    expect(out.content).toBe('第一行内容')

    const singleHuge = sliceReadFileContent('你好世界你好世界', {}, 10)
    expect(singleHuge.truncated).toBe(true)
    expect(Buffer.byteLength(singleHuge.content, 'utf8')).toBeLessThanOrEqual(10)
    expect(singleHuge.content).toBe('你好世')
  })
})
