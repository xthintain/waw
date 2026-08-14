import { describe, expect, it } from 'vitest'
import {
  extractActionDescription,
  extractShellCommand,
  isJsonDebrisLine,
  resultPreviewText,
  truncateCommandPreview,
} from '../src/lib/tool-run'
import type { CallToolResult } from '@waw/shared-types'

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

describe('resultPreviewText', () => {
  it('shell 输出摘要含 exit 与首行 stdout', () => {
    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ exitCode: 0, stdout: 'hi\n', stderr: '' }),
        },
      ],
    }
    expect(resultPreviewText('shell_exec', result)).toBe('exit 0 · hi')
  })

  it('pretty JSON 首行是 { 时不直接展示大括号', () => {
    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: '{\n  "query": "mem",\n  "hits": [1, 2]\n}',
        },
      ],
    }
    const preview = resultPreviewText('search_tools', result)
    expect(preview).toBeTruthy()
    expect(preview).not.toMatch(/^[{[]/)
    expect(preview).toContain('mem')
  })

  it('纯碎片 { / [ 返回 null', () => {
    expect(
      resultPreviewText('echo', {
        content: [{ type: 'text', text: '{' }],
      }),
    ).toBeNull()
    expect(isJsonDebrisLine('{')).toBe(true)
    expect(isJsonDebrisLine('[')).toBe(true)
  })
})

describe('extractShellCommand / truncateCommandPreview', () => {
  it('提取并压缩空白', () => {
    expect(extractShellCommand({ command: '  ls  -la  ' })).toBe('ls -la')
  })

  it('过长命令标题省略，完整命令仍可取出', () => {
    const long = `echo ${'a'.repeat(80)}`
    expect(extractShellCommand({ command: long })).toBe(long)
    const preview = truncateCommandPreview(long)
    expect(preview.endsWith('…')).toBe(true)
    expect(preview.length).toBe(49)
  })
})
