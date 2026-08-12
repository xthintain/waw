import { describe, expect, it } from 'vitest'
import {
  stripToolJsonArtifacts,
  trimTrailingPartialToolJson,
} from '../src/business/tool-output-sanitize'

describe('tool-output-sanitize (server)', () => {
  it('stripToolJsonArtifacts 移除 hint 字段', () => {
    const json = `{
  "exitCode": 127,
  "timedOut": false,
  "truncated": false,
  "stdout": "",
  "stderr": "not found",
  "hint": "安装 browser-use"
}`
    expect(stripToolJsonArtifacts(`x\n${json}`)).toBe('x')
  })

  it('trimTrailingPartialToolJson', () => {
    expect(trimTrailingPartialToolJson('a { "stdout"')).toBe('a')
  })
})
