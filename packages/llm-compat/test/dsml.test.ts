import { describe, expect, it } from 'vitest'
import {
  buildDsmlToolsSystemAppendix,
  encodeMessagesForDsmlCompat,
  extractDsmlFromAssistantText,
  DsmlTextExtractor,
} from '../src/dsml'
import type { LlmMessage, LlmOpenAiTool } from '../src/types'

const SINGLE = '｜DSML｜'
const tools: LlmOpenAiTool[] = [
  {
    type: 'function',
    function: {
      name: 'echo',
      description: 'echo text',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' }, n: { type: 'number' } },
        required: ['text'],
      },
    },
  },
]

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
  it('system appendix 含工具 schema 与 DSML 示例', () => {
    const appendix = buildDsmlToolsSystemAppendix(tools)
    expect(appendix).toContain('## Tools')
    expect(appendix).toContain('echo')
    expect(appendix).toContain(`<${SINGLE}tool_calls>`)
  })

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
