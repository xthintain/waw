import { describe, expect, it } from 'vitest'
import { parseOpenAiSse } from '../src/wire/openai-chat'

function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.join('\n')))
      controller.close()
    },
  })
}

describe('parseOpenAiSse', () => {
  it('累积 delta.tool_calls 并在 [DONE] 时产出', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"echo","arguments":""}}]}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"text\\":\\"hi\\"}"}}]}}]}',
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toEqual([
      { type: 'tool_call', tool: 'echo', args: { text: 'hi' }, callId: 'call_1' },
    ])
  })

  it('SGLang 风格：finish chunk 在 message.tool_calls 携带完整调用', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"thinking..."}}]}',
      '',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls","message":{"tool_calls":[{"index":0,"id":"call_x","type":"function","function":{"name":"shell_exec","arguments":"{\\"command\\":\\"ls\\"}"}}]}}]}',
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items.find((i) => i.type === 'text')).toMatchObject({ text: 'thinking...' })
    expect(items.find((i) => i.type === 'tool_call')).toMatchObject({
      tool: 'shell_exec',
      callId: 'call_x',
      args: { command: 'ls' },
    })
  })

  it('流提前关闭时仍 flush 已累积的 tool_calls', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_2","function":{"name":"echo","arguments":"{}"}}]}}]}',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toEqual([{ type: 'tool_call', tool: 'echo', args: {}, callId: 'call_2' }])
  })
})
