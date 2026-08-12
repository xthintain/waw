import { describe, expect, it } from 'vitest'
import { extractActionDescription, resultPreviewText } from '../src/lib/tool-run'
import type { CallToolResult } from '@waw/shared-types'

describe('extractActionDescription', () => {
  it('从 args.description 提取并截断至 6 字', () => {
    expect(extractActionDescription({ description: '查版本号' })).toBe('查版本号')
    expect(extractActionDescription({ description: '  安装浏览器插件  ' })).toBe('安装浏览器插')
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
})
