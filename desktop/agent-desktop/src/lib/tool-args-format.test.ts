import { describe, expect, it } from 'vitest'
import { formatToolArgs } from './tool-args-format'

describe('formatToolArgs', () => {
  it('空输入返回空串', () => {
    expect(formatToolArgs('')).toBe('')
    expect(formatToolArgs('   \n ')).toBe('')
  })

  it('普通命令原样保留（仅去首尾空白）', () => {
    expect(formatToolArgs('  ls -la /tmp  ')).toBe('ls -la /tmp')
    expect(formatToolArgs('rg -n "formatToolArgs" src')).toBe('rg -n "formatToolArgs" src')
  })

  it('对象按两空格美化', () => {
    expect(formatToolArgs('{"command":"ls -la","cwd":"/tmp"}')).toBe(
      '{\n  "command": "ls -la",\n  "cwd": "/tmp"\n}',
    )
  })

  it('数组按两空格美化', () => {
    expect(formatToolArgs('[1,{"a":true},{"a":false}]')).toBe(
      '[\n  1,\n  {\n    "a": true\n  },\n  {\n    "a": false\n  }\n]',
    )
  })

  it('嵌套对象保持结构', () => {
    expect(formatToolArgs('{"a":{"b":{"c":[1,2]}}}')).toBe(
      '{\n  "a": {\n    "b": {\n      "c": [\n        1,\n        2\n      ]\n    }\n  }\n}',
    )
  })

  it('截断/非法 JSON 原样返回', () => {
    expect(formatToolArgs('{"command":"ls -la"')).toBe('{"command":"ls -la"')
    expect(formatToolArgs('{not json}')).toBe('{not json}')
    expect(formatToolArgs('[1, 2,')).toBe('[1, 2,')
  })

  it('原始值不加引号也不重排', () => {
    expect(formatToolArgs('{123}')).toBe('{123}')
    expect(formatToolArgs('[] trailing')).toBe('[] trailing')
  })

  it('空对象与空数组照常美化', () => {
    expect(formatToolArgs('{}')).toBe('{}')
    expect(formatToolArgs('[]')).toBe('[]')
  })

  it('Unicode 与转义字符保留', () => {
    expect(formatToolArgs('{"path":"/tmp/中文.txt","q":"a\\"b\\nc"}')).toBe(
      '{\n  "path": "/tmp/中文.txt",\n  "q": "a\\"b\\nc"\n}',
    )
  })

  it('超过 12 KB 不解析，原样返回', () => {
    const big = `{"text":"${'x'.repeat(13_000)}"}`
    expect(formatToolArgs(big)).toBe(big)
  })
})
