import { describe, expect, it } from 'vitest'
import { buildResponsesBody } from '../src/wire/responses-request'
import { parseResponsesSse } from '../src/wire/openai-responses'
import { createWireToolNameMap, WIRE_TOOL_NAME_PATTERN } from '../src/wire/tool-name'

describe('responses wire tool names', () => {
  // Regression pin: every streaming request MUST ask the upstream to stream.
  // A gateway that defaults to non-streaming JSON would otherwise hand back a
  // body the SSE parser cannot read (silent empty turn).
  it('always requests stream: true', () => {
    const body = buildResponsesBody('gpt-5', 0.2, [{ role: 'user', content: 'hi' }])
    expect(body.stream).toBe(true)
  })

  it('把 canonical 名编码成上游允许的 tools[].name', () => {
    const body = buildResponsesBody(
      'gpt-5',
      0.2,
      [{ role: 'user', content: 'hi' }],
      [
        {
          type: 'function',
          function: {
            name: 'misc::echo',
            description: 'echo',
            parameters: { type: 'object', properties: {} },
          },
        },
        {
          type: 'function',
          function: {
            name: 'cmd::plan::create',
            parameters: { type: 'object', properties: {} },
          },
        },
        {
          type: 'function',
          function: {
            name: 'workspace.read/image',
            parameters: { type: 'object', properties: {} },
          },
        },
      ],
    )
    const tools = body.tools as Array<{ name: string }>
    expect(tools.map((t) => t.name)).toEqual([
      'misc-echo',
      'cmd-plan-create',
      'workspace-read-image',
    ])
    for (const t of tools) {
      expect(t.name).toMatch(WIRE_TOOL_NAME_PATTERN)
    }
  })

  it('回放 function_call 时同样编码 name', () => {
    const body = buildResponsesBody('gpt-5', 0.2, [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'shell::exec', arguments: '{"command":"ls"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    ])
    const input = body.input as Array<{ type?: string; name?: string }>
    const fc = input.find((i) => i.type === 'function_call')
    expect(fc?.name).toBe('shell-exec')
    expect(fc?.name).toMatch(WIRE_TOOL_NAME_PATTERN)
  })

  it('SSE function_call 名经映射表解回 canonical', async () => {
    const names = createWireToolNameMap(['misc::echo'])
    const sse = [
      'event: response.output_item.added',
      `data: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"call_1","name":"${names.encode('misc::echo')}"}}`,
      '',
      'event: response.function_call_arguments.done',
      'data: {"type":"response.function_call_arguments.done","item_id":"fc_1","call_id":"call_1","arguments":"{\\"text\\":\\"hi\\"}"}',
      '',
    ].join('\n')

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })

    const items = []
    for await (const item of parseResponsesSse(
      stream,
      new AbortController().signal,
      names.decode,
    )) {
      items.push(item)
    }
    expect(items.find((i) => i.type === 'tool_call')).toMatchObject({
      tool: 'misc::echo',
      callId: 'call_1',
    })
  })

  it('vLLM 风格：delta + output_text.done + completed 只拼一次正文', async () => {
    const sse = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"你好"}',
      '',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"世界"}',
      '',
      'event: response.output_text.done',
      'data: {"type":"response.output_text.done","text":"你好世界"}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"你好世界"}]}]}}',
      '',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const texts: string[] = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      if (item.type === 'text') texts.push(item.text)
    }
    expect(texts.join('')).toBe('你好世界')
  })

  it('completed 里的整段 output_text 不再重复已流式的 delta', async () => {
    const sse = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"你好！"}',
      '',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"今天想一起做点什么？"}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"你好！今天想一起做点什么？"}]}]}}',
      '',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const texts: string[] = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      if (item.type === 'text') texts.push(item.text)
    }
    expect(texts.join('')).toBe('你好！今天想一起做点什么？')
  })

  it('没有 delta 时 output_text.done 下发正文', async () => {
    const sse = [
      'event: response.output_text.done',
      'data: {"type":"response.output_text.done","text":"only-done"}',
      '',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const texts: string[] = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      if (item.type === 'text') texts.push(item.text)
    }
    expect(texts).toEqual(['only-done'])
  })

  it('没有 delta 时 completed 仍下发正文', async () => {
    const sse = [
      'event: response.completed',
      'data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"only-final"}]}]}}',
      '',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const texts: string[] = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      if (item.type === 'text') texts.push(item.text)
    }
    expect(texts).toEqual(['only-final'])
  })

  it('并行多个 tool 时只回放最后一次执行的 function_call', () => {
    const body = buildResponsesBody('gpt-5', 0.2, [
      { role: 'user', content: 'run' },
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_Kod81ExHyCJKh0wuJQKmb8mt',
            type: 'function',
            function: { name: 'shell::exec', arguments: '{"command":"ls"}' },
          },
          {
            id: 'call_other',
            type: 'function',
            function: { name: 'misc::echo', arguments: '{}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_Kod81ExHyCJKh0wuJQKmb8mt', content: 'ok' },
    ])
    const input = body.input as Array<{ type?: string; call_id?: string; output?: string }>
    const calls = input.filter((i) => i.type === 'function_call')
    const outs = input.filter((i) => i.type === 'function_call_output')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.call_id).toBe('call_Kod81ExHyCJKh0wuJQKmb8mt')
    expect(outs).toHaveLength(1)
    expect(outs[0]?.output).toBe('ok')
  })

  it('最后不是 tool 结果时不回放 function_call（含未执行完的 tool_calls）', () => {
    const body = buildResponsesBody('gpt-5', 0.2, [
      { role: 'user', content: 'run' },
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_pending',
            type: 'function',
            function: { name: 'shell::exec', arguments: '{"command":"ls"}' },
          },
        ],
      },
    ])
    const input = body.input as Array<{ type?: string }>
    expect(input.filter((i) => i.type === 'function_call')).toHaveLength(0)
    expect(input.filter((i) => i.type === 'function_call_output')).toHaveLength(0)
  })

  it('已完成的历史 tool 回合不回放 function_call，结果挂 user', () => {
    const body = buildResponsesBody('gpt-5', 0.2, [
      { role: 'user', content: 'first' },
      {
        role: 'assistant',
        tool_calls: [
          { id: 'old', type: 'function', function: { name: 'misc::echo', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'old', content: 'old-ok' },
      { role: 'user', content: 'again' },
    ])
    const input = body.input as Array<{ type?: string; role?: string; content?: unknown }>
    expect(input.filter((i) => i.type === 'function_call')).toHaveLength(0)
    expect(input.filter((i) => i.type === 'function_call_output')).toHaveLength(0)
    expect(input.some((i) => i.role === 'assistant')).toBe(false)
    const archived = input.find(
      (i) => i.role === 'user' && JSON.stringify(i.content ?? '').includes('old-ok'),
    )
    expect(archived).toBeTruthy()
    expect(JSON.stringify(archived?.content ?? '')).toContain('非当前调用')
  })

  it('已有 tool 结果时不重复补 output', () => {
    const body = buildResponsesBody('gpt-5', 0.2, [
      { role: 'user', content: 'run' },
      {
        role: 'assistant',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'misc::echo', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    ])
    const outs = (body.input as Array<{ type?: string }>).filter(
      (i) => i.type === 'function_call_output',
    )
    expect(outs).toHaveLength(1)
  })

  it('user image_url 编成 Responses input_image（image_url 为字符串）', () => {
    const dataUrl = 'data:image/png;base64,AAA'
    const body = buildResponsesBody('gpt-5', 0.2, [
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
        ],
      },
    ])
    const input = body.input as Array<{ role?: string; content?: unknown }>
    expect(input[0]?.content).toEqual([
      { type: 'input_text', text: '看图' },
      { type: 'input_image', image_url: dataUrl },
    ])
  })

  it('systemPrompt 写入 instructions', () => {
    const body = buildResponsesBody(
      'gpt-5',
      0.2,
      [{ role: 'user', content: 'hi' }],
      undefined,
      undefined,
      'you are a helper',
    )
    expect(body.instructions).toBe('you are a helper')
  })
})
