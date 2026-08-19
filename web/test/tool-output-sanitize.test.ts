import { describe, expect, it } from 'vitest'
import {
  stripToolJsonArtifacts,
  trimTrailingPartialToolJson,
} from '../src/lib/tool-output-sanitize'

describe('tool-output-sanitize', () => {
  it('stripToolJsonArtifacts 移除完整工具 JSON', () => {
    const json = `{
  "exitCode": 127,
  "timedOut": false,
  "truncated": false,
  "stdout": "",
  "stderr": "browser-use: not found"
}`
    const text = `开始验证\n${json}\n继续说明`
    // 去掉 JSON 后保留段落空行，避免 Markdown 列表/段落塌成一段
    expect(stripToolJsonArtifacts(text)).toBe('开始验证\n\n继续说明')
  })

  it('trimTrailingPartialToolJson 去掉末尾未闭合 JSON', () => {
    expect(trimTrailingPartialToolJson('前文\n{\n  "exitCode": 127,')).toBe('前文')
    expect(trimTrailingPartialToolJson('前文\n{')).toBe('前文')
  })

  it('stripToolJsonArtifacts 移除流式 JSON 字段行', () => {
    const text = '说明\n"stdout": "HTTP状态: 200",\n"exitCode": 0,\n后文'
    expect(stripToolJsonArtifacts(text)).toBe('说明\n后文')
  })

  it('stripToolJsonArtifacts 剥离 DSML 工具调用块与孤儿标签', () => {
    const tok = '｜DSML｜'
    const text = `验收通过
</${tok}tool_calls>
说明文字
<${tok}tool_calls>
<${tok}invoke name="shell_exec">
<${tok}parameter name="command" string="true">echo hi</${tok}parameter>
</${tok}invoke>
</${tok}tool_calls>`
    const out = stripToolJsonArtifacts(text)
    expect(out).toContain('验收通过')
    expect(out).toContain('说明文字')
    expect(out).not.toMatch(/DSML/)
    expect(out).not.toContain('shell_exec')
  })
})
