import { describe, expect, it } from 'vitest'
import {
  encodeMessagesForDsmlCompat,
  extractDsmlFromAssistantText,
  scrubDsmlArtifacts,
  scrubDsmlInLlmMessages,
  DsmlTextExtractor,
} from '../src/dsml'
import type { LlmMessage } from '../src/types'

const SINGLE = '｜DSML｜'

describe('extractDsmlFromAssistantText', () => {
  it('解析单杠 DSML tool_calls 并剥离正文', () => {
    const raw = `先说明一下。
<${SINGLE}tool_calls>
<${SINGLE}invoke name="echo">
<${SINGLE}parameter name="text" string="true">hi</${SINGLE}parameter>
<${SINGLE}parameter name="n" string="false">2</${SINGLE}parameter>
</${SINGLE}invoke>
</${SINGLE}tool_calls>`
    const r = extractDsmlFromAssistantText(raw)
    expect(r.cleanText.trim()).toBe('先说明一下。')
    expect(r.toolCalls).toHaveLength(1)
    expect(r.toolCalls[0]).toMatchObject({
      name: 'echo',
      args: { text: 'hi', n: 2 },
    })
    expect(r.toolCalls[0]!.callId).toMatch(/^dsml_/)
  })

  it('兼容双杠与 function_calls 外壳', () => {
    const tok = '｜｜DSML｜｜'
    const raw = `<${tok}function_calls>
<${tok}invoke name="echo">
<${tok}parameter name="text" string="true">x</${tok}parameter>
</${tok}invoke>
</${tok}function_calls>`
    const r = extractDsmlFromAssistantText(raw)
    expect(r.toolCalls[0]).toMatchObject({ name: 'echo', args: { text: 'x' } })
    expect(r.cleanText).toBe('')
  })

  it('无 DSML 时原样返回', () => {
    const r = extractDsmlFromAssistantText('普通回复')
    expect(r).toEqual({ cleanText: '普通回复', toolCalls: [] })
  })

  it('剥离孤儿闭标签与夹杂正文', () => {
    const raw = `验收通过
</${SINGLE}tool_calls>
t6 已完成
<${SINGLE}tool_calls>
<${SINGLE}invoke name="shell_exec">
<${SINGLE}parameter name="command" string="true">echo ok</${SINGLE}parameter>
</${SINGLE}invoke>
</${SINGLE}tool_calls>`
    const r = extractDsmlFromAssistantText(raw)
    expect(r.cleanText).toContain('验收通过')
    expect(r.cleanText).toContain('t6 已完成')
    expect(r.cleanText).not.toMatch(/DSML/)
    expect(r.toolCalls).toHaveLength(1)
    expect(r.toolCalls[0]).toMatchObject({ name: 'shell_exec' })
  })

  it('兼容杠两侧空格的 DSML 标记', () => {
    const raw = `前文
< | DSML | tool_calls >
< | DSML | invoke name="echo" >
< | DSML | parameter name="text" string="true">hi</ | DSML | parameter >
</ | DSML | invoke >
</ | DSML | tool_calls >`
    const r = extractDsmlFromAssistantText(raw)
    expect(r.cleanText.trim()).toBe('前文')
    expect(r.toolCalls[0]).toMatchObject({ name: 'echo', args: { text: 'hi' } })
  })
})

describe('DsmlTextExtractor 流式', () => {
  it('跨 chunk 拼出完整块后再产出 tool_call', () => {
    const ex = new DsmlTextExtractor()
    const parts = [
      '看一下',
      `<${SINGLE}tool_cal`,
      `ls>\n<${SINGLE}invoke name="echo">\n`,
      `<${SINGLE}parameter name="text" string="true">ok</${SINGLE}parameter>\n`,
      `</${SINGLE}invoke>\n</${SINGLE}tool_calls>`,
    ]
    const out = parts.flatMap((p) => ex.push(p)).concat(ex.finish())
    expect(
      out
        .filter((i) => i.type === 'text')
        .map((i) => (i as { text: string }).text)
        .join(''),
    ).toBe('看一下')
    expect(out.find((i) => i.type === 'tool_call')).toMatchObject({
      type: 'tool_call',
      tool: 'echo',
      args: { text: 'ok' },
    })
  })
})

describe('encode DSML', () => {
  it('把 tool 角色收成 user 的 tool_result，assistant tool_calls 写成 DSML', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: 'run' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'echo', arguments: '{"text":"hi"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'hi' },
      { role: 'user', content: 'again' },
    ]
    const encoded = encodeMessagesForDsmlCompat(messages)
    expect(encoded.some((m) => (m as { role: string }).role === 'tool')).toBe(false)
    const asst = encoded.find((m) => (m as { role: string }).role === 'assistant') as {
      content: string
      tool_calls?: unknown
    }
    expect(asst.tool_calls).toBeUndefined()
    expect(asst.content).toContain(`<${SINGLE}invoke name="echo">`)
    const toolUser = encoded.find(
      (m) =>
        (m as { role: string }).role === 'user' &&
        String((m as { content: string }).content).includes('<tool_result>'),
    ) as { content: string }
    expect(toolUser.content).toContain('<tool_result>hi</tool_result>')
  })
})

describe('scrubDsmlArtifacts / scrubDsmlInLlmMessages', () => {
  it('剥离孤儿 closers 且不保留 DSML', () => {
    const raw = `说明文字。\n</parameter>\n</invoke>\n</${SINGLE}tool_calls>\nsed -n '1,2p' /tmp/x</parameter>`
    const clean = scrubDsmlArtifacts(raw)
    expect(clean).toContain('说明文字')
    expect(clean).not.toMatch(/parameter|invoke|DSML|tool_calls/)
    expect(clean).toContain("sed -n '1,2p'")
  })

  it('清洗 llm messages 保留已有 tool_calls', () => {
    const { messages, changed } = scrubDsmlInLlmMessages([
      {
        role: 'assistant',
        content: `ok</parameter>`,
        tool_calls: [{ id: '1', function: { name: 'echo', arguments: '{}' } }],
      },
    ])
    expect(changed).toBe(true)
    expect(messages[0]).toMatchObject({
      content: 'ok',
      tool_calls: [{ id: '1', function: { name: 'echo' } }],
    })
  })
})
