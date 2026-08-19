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
    expect(items.find((i) => i.type === 'text')).toBeUndefined()
    expect(items.find((i) => i.type === 'thinking')).toMatchObject({ text: 'thinking...' })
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

  it('正文中的 DSML：未开 dsmlCompat 时原样进 text，不转 tool_call', async () => {
    const tok = '｜DSML｜'
    const chunk =
      `先说一句。<${tok}tool_calls>\n<${tok}invoke name="echo">\n` +
      `<${tok}parameter name="text" string="true">hi</${tok}parameter>\n` +
      `</${tok}invoke>\n</${tok}tool_calls>`
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items.find((i) => i.type === 'tool_call')).toBeUndefined()
    const text = items
      .filter((i) => i.type === 'text')
      .map((i) => (i as { text: string }).text)
      .join('')
    expect(text).toContain('tool_calls')
  })

  it('正文中的 DSML：dsmlCompat 开启时剥离并转为结构化 tool_call', async () => {
    const tok = '｜DSML｜'
    const chunk =
      `先说一句。<${tok}tool_calls>\n<${tok}invoke name="echo">\n` +
      `<${tok}parameter name="text" string="true">hi</${tok}parameter>\n` +
      `</${tok}invoke>\n</${tok}tool_calls>`
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal, {
      dsmlCompat: true,
    })) {
      items.push(item)
    }
    const text = items
      .filter((i) => i.type === 'text')
      .map((i) => (i as { text: string }).text)
      .join('')
    expect(text).toContain('先说一句')
    expect(text).not.toMatch(/DSML|tool_calls/)
    expect(items.find((i) => i.type === 'tool_call')).toMatchObject({
      tool: 'echo',
      args: { text: 'hi' },
    })
  })

  it('abort 时 cancel reader，不卡在 read()', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start() {
        // 永不 enqueue：模拟等下一帧 token
      },
      cancel() {
        cancelled = true
      },
    })
    const ac = new AbortController()
    const pending = parseOpenAiSse(stream, ac.signal).next()
    ac.abort()
    const raced = await Promise.race([
      pending.then(() => 'done' as const),
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 300)),
    ])
    expect(raced).toBe('done')
    expect(cancelled).toBe(true)
  })

  it('同帧 reasoning_content + content：先收齐思考，正文不插队', async () => {
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'a', content: 'hello' } }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'b', content: 'world' } }] })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toEqual([
      { type: 'thinking', text: 'a' },
      { type: 'thinking', text: 'b' },
      { type: 'text', text: 'helloworld' },
    ])
  })

  it('隔帧交替 reasoning / content 时正文挂起到思考结束', async () => {
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'a' } }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'hello' } }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'b' } }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'world' } }] })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toEqual([
      { type: 'thinking', text: 'a' },
      { type: 'thinking', text: 'b' },
      { type: 'text', text: 'helloworld' },
    ])
  })

  it('content parts 数组与 object reasoning 能抽出 thinking', async () => {
    const sse = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              reasoning: { content: 'plan' },
              content: [{ type: 'text', text: 'ans' }],
            },
          },
        ],
      })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toEqual([
      { type: 'thinking', text: 'plan' },
      { type: 'text', text: 'ans' },
    ])
  })

  it('工具轮：content 规划进 thinking，不进正文', async () => {
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '先想一步' } }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'browser-use 不可用。我用 playwright 截图。' } }] })}`,
      '',
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', function: { name: 'shell_exec', arguments: '{}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items.filter((i) => i.type === 'text')).toEqual([])
    expect(
      items.filter((i) => i.type === 'thinking').map((i) => (i as { text: string }).text),
    ).toEqual(['先想一步', 'browser-use 不可用。我用 playwright 截图。'])
    expect(items.find((i) => i.type === 'tool_call')).toMatchObject({
      tool: 'shell_exec',
      callId: 'call_1',
    })
  })

  it('后续工具轮没有 reasoning_content 时，content 仍进 thinking', async () => {
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: '让我改用 headless chrome。' } }] })}`,
      '',
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_2', function: { name: 'shell_exec', arguments: '{}' } },
              ],
            },
          },
        ],
      })}`,
      '',
      'data: [DONE]',
      '',
    ]
    const items = []
    for await (const item of parseOpenAiSse(sseStream(sse), new AbortController().signal)) {
      items.push(item)
    }
    expect(items.filter((i) => i.type === 'text')).toEqual([])
    expect(items.find((i) => i.type === 'thinking')).toMatchObject({
      type: 'thinking',
      text: '让我改用 headless chrome。',
    })
  })
})
