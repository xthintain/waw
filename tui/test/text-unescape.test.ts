import { describe, expect, it } from 'vitest'
import { readableModelText } from '../src/agent/text-unescape.js'

/**
 * A model's escaped newlines are restored for humans — except where `\n` is
 * DATA. A Windows path has no real newline and would be split mid-filename.
 */
describe('readableModelText', () => {
  it('turns escaped newlines into real ones', () => {
    expect(readableModelText('请确认：\\n\\n1. 第一步')).toBe('请确认：\n\n1. 第一步')
    expect(readableModelText('a\\tb')).toBe('a\tb')
  })

  it('leaves text that already has real newlines alone', () => {
    const text = 'first\nsecond \\n third'
    expect(readableModelText(text)).toBe(text)
  })

  it('leaves a Windows path verbatim', () => {
    expect(readableModelText('确认写入 C:\\node_modules\\x 吗？')).toBe(
      '确认写入 C:\\node_modules\\x 吗？',
    )
    expect(readableModelText('C:\\temp\\new')).toBe('C:\\temp\\new')
  })
})
