import { describe, expect, it } from 'vitest'
import {
  extractActionDescription,
  formatToolArgsDisplay,
  isJsonDebrisLine,
} from '../src/lib/tool-run'
import { toolCapability } from '../src/lib/tool-catalog'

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

describe('formatToolArgsDisplay', () => {
  it('shell_exec 用原文 command，不把引号显示成转义斜杠', () => {
    const text = formatToolArgsDisplay('shell::exec', {
      command: 'echo "index导出:" && node -e "console.log(1)"',
      description: '查看导出',
    })
    expect(text).toContain('echo "index导出:"')
    expect(text).not.toContain('\\"')
    expect(text).toContain('description:')
    expect(text).toContain('查看导出')
  })

  it('非 shell 工具仍 JSON 展示', () => {
    expect(formatToolArgsDisplay('echo', { text: 'hi' })).toContain('"text"')
  })

  it('apply_patch 用原文 patch，真换行不会显示成两个字符 \\n', () => {
    const text = formatToolArgsDisplay('cmd::apply_patch', {
      patch: '--- a/x\n+++ b/x\n',
    })
    expect(text).toContain('--- a/x\n+++ b/x')
    expect(text).not.toContain('\\n')
  })
})

describe('isJsonDebrisLine', () => {
  it('识别纯碎片', () => {
    expect(isJsonDebrisLine('{')).toBe(true)
    expect(isJsonDebrisLine('[')).toBe(true)
    expect(isJsonDebrisLine('ok')).toBe(false)
  })
})

describe('toolCapability', () => {
  it('识别 shell 类能力', () => {
    expect(toolCapability('shell::exec').isShell).toBe(true)
    expect(toolCapability('bash').isShell).toBe(true)
    expect(toolCapability('echo').isShell).toBe(false)
  })
})
