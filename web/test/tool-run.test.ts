import { describe, expect, it } from 'vitest'
import { extractActionDescription, isJsonDebrisLine, toolCategory } from '../src/lib/tool-run'

describe('extractActionDescription', () => {
  it('从 args.description 提取且不截断', () => {
    expect(extractActionDescription({ description: '查版本号' })).toBe('查版本号')
    expect(extractActionDescription({ description: '  列出根目录内容  ' })).toBe('列出根目录内容')
    const long = '一二三四五六七八九十一二三四五六七'
    expect(extractActionDescription({ description: long })).toBe(long)
  })

  it('缺失或非字符串时返回 null', () => {
    expect(extractActionDescription({})).toBeNull()
    expect(extractActionDescription(null)).toBeNull()
    expect(extractActionDescription({ description: 1 })).toBeNull()
    expect(extractActionDescription({ description: '   ' })).toBeNull()
  })
})

describe('isJsonDebrisLine', () => {
  it('识别纯碎片', () => {
    expect(isJsonDebrisLine('{')).toBe(true)
    expect(isJsonDebrisLine('[')).toBe(true)
    expect(isJsonDebrisLine('ok')).toBe(false)
  })
})

describe('toolCategory', () => {
  it('识别内置工具类别', () => {
    expect(toolCategory('shell_exec')).toBe('shell')
    expect(toolCategory('switch_workspace')).toBe('workspace')
    expect(toolCategory('echo')).toBe('default')
  })
})
