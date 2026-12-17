import { describe, expect, it } from 'vitest'
import { buildAuthHeaders, inferAuthStrategy, maskApiKey } from '../src/auth'
import {
  buildUpstreamUrl,
  inferWireFormatFromBaseUrl,
  normalizeWireFormat,
  wireForModel,
} from '../src/endpoint'
import { importCcSwitchClaudePreset } from '../src/preset-from-cc-switch'
import { getPresetById } from '../src/presets'

describe('llm-compat auth', () => {
  it('anthropic 策略使用 x-api-key', () => {
    const h = buildAuthHeaders('anthropic', 'sk-test')
    expect(h['x-api-key']).toBe('sk-test')
    expect(h['anthropic-version']).toBe('2023-06-01')
  })

  it('空 key 不写鉴权头（仍带 anthropic-version）', () => {
    const h = buildAuthHeaders('anthropic', '')
    expect(h['x-api-key']).toBeUndefined()
    expect(h.authorization).toBeUndefined()
    expect(h['anthropic-version']).toBe('2023-06-01')
    expect(buildAuthHeaders('bearer', '  ').authorization).toBeUndefined()
  })

  it('maskApiKey 脱敏', () => {
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-1...cdef')
  })
})

import { buildResponsesBody } from '../src/wire/responses-request'
import { parseResponsesSse } from '../src/wire/openai-responses'
import { buildOpenAiChatRequestBody, parseOpenAiSse } from '../src/wire/openai-chat'
import { buildAnthropicBody } from '../src/wire/anthropic-messages'
import { applyReasoningToBody } from '../src/reasoning'

describe('llm-compat endpoint', () => {
  it('openai_chat 拼接 chat/completions', () => {
    expect(buildUpstreamUrl('https://api.openai.com/v1', 'openai_chat')).toBe(
      'https://api.openai.com/v1/chat/completions',
    )
  })

  it('anthropic 拼接 messages', () => {
    expect(buildUpstreamUrl('https://api.deepseek.com/anthropic', 'anthropic_messages')).toBe(
      'https://api.deepseek.com/anthropic/v1/messages',
    )
  })

  it('deepseek 预设推断 anthropic_messages', () => {
    const preset = getPresetById('deepseek')
    expect(preset?.wireFormat).toBe('anthropic_messages')
    expect(buildUpstreamUrl(preset!.baseUrl, preset!.wireFormat)).toBe(
      'https://api.deepseek.com/anthropic/v1/messages',
    )
  })

  it('inferWireFormatFromBaseUrl', () => {
    expect(inferWireFormatFromBaseUrl('https://api.deepseek.com/anthropic')).toBe(
      'anthropic_messages',
    )
    expect(inferWireFormatFromBaseUrl('https://api.openai.com/v1')).toBe('openai_chat')
  })

  it('normalizeWireFormat', () => {
    expect(normalizeWireFormat('anthropic')).toBe('anthropic_messages')
    expect(normalizeWireFormat('openai_chat')).toBe('openai_chat')
    expect(normalizeWireFormat('openai_responses')).toBe('openai_responses')
  })

  it('openai_responses 拼接 responses 路径', () => {
    expect(buildUpstreamUrl('https://api.openai.com/v1', 'openai_responses')).toBe(
      'https://api.openai.com/v1/responses',
    )
  })

  it('wireForModel 只改写 ccs-claude 别名', () => {
    expect(wireForModel('ccs-claude-workbuddy--deepseek-v4.1-flash', 'openai_chat')).toBe(
      'anthropic_messages',
    )
    expect(wireForModel('ccs-claude-x', 'openai_responses')).toBe('anthropic_messages')
    expect(wireForModel('ccs-claude-x', 'anthropic_messages')).toBe('anthropic_messages')
    expect(wireForModel('ccs-claude-x', 'anthropic')).toBe('anthropic_messages')
    expect(wireForModel('gpt-4o-mini', 'openai_responses')).toBe('openai_responses')
    expect(wireForModel('gpt-4o-mini', undefined)).toBe('openai_chat')
    expect(wireForModel(undefined, 'anthropic_messages')).toBe('anthropic_messages')
  })
})

describe('responses wire', () => {
  it('buildResponsesBody 提升 tool_call 为 function_call', () => {
    const body = buildResponsesBody(
      'gpt-4o-mini',
      0.2,
      [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'echo', arguments: '{"text":"x"}' } },
          ],
        },
        { role: 'tool', tool_call_id: 'c1', content: 'ok' },
      ],
      [{ type: 'function', function: { name: 'echo', parameters: { type: 'object' } } }],
    )
    const input = body.input as unknown[]
    expect(input.some((i) => (i as { type?: string }).type === 'function_call')).toBe(true)
    expect(input.some((i) => (i as { type?: string }).type === 'function_call_output')).toBe(true)
    expect(body).not.toHaveProperty('temperature')
  })

  it('parseResponsesSse 解析 output_text 与 function_call（item.id !== call_id）', async () => {
    const sse = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"Hello"}',
      '',
      'event: response.output_item.added',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"echo"}}',
      '',
      'event: response.function_call_arguments.delta',
      'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","call_id":"call_1","delta":"{\\"text\\":\\"hi\\"}"}',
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
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      items.push(item)
    }
    expect(items.find((i) => i.type === 'text')).toMatchObject({ text: 'Hello' })
    const toolCalls = items.filter((i) => i.type === 'tool_call')
    expect(toolCalls).toHaveLength(1)
    expect(toolCalls[0]).toMatchObject({
      tool: 'echo',
      callId: 'call_1',
      args: { text: 'hi' },
    })
    expect(items.find((i) => i.type === 'finish')).toEqual({ type: 'finish', end: 'eof' })
  })

  it('parseResponsesSse 仅 delta 累积且 item_id !== call_id 时不丢参数', async () => {
    const sse = [
      'event: response.output_item.added',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_2","call_id":"call_2","name":"echo","arguments":""}}',
      '',
      'event: response.function_call_arguments.delta',
      'data: {"type":"response.function_call_arguments.delta","item_id":"fc_2","delta":"{\\"a\\":"}',
      '',
      'event: response.function_call_arguments.delta',
      'data: {"type":"response.function_call_arguments.delta","item_id":"fc_2","delta":"1}"}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"status":"completed","output":[]}}',
      '',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const items = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      items.push(item)
    }
    const calls = items.filter((i) => i.type === 'tool_call')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ tool: 'echo', callId: 'call_2', args: { a: 1 } })
    expect(items.find((i) => i.type === 'finish')).toEqual({
      type: 'finish',
      end: 'completed',
    })
  })

  it('parseResponsesSse 参数截断默认丢弃并报 incompleteTool；repair 允许时补全', async () => {
    const sse = [
      'event: response.output_item.added',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_3","call_id":"call_3","name":"echo"}}',
      '',
      'event: response.function_call_arguments.done',
      'data: {"type":"response.function_call_arguments.done","item_id":"fc_3","call_id":"call_3","arguments":"{\\"text\\":\\"unfinished"}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"status":"completed","output":[]}}',
      '',
    ].join('\n')
    const makeStream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse))
          controller.close()
        },
      })
    const dropped = []
    for await (const item of parseResponsesSse(makeStream(), new AbortController().signal)) {
      dropped.push(item)
    }
    expect(dropped.filter((i) => i.type === 'tool_call')).toHaveLength(0)
    expect(dropped.find((i) => i.type === 'finish')).toEqual({
      type: 'finish',
      end: 'completed',
      stopReason: 'incomplete_tool_call',
      incompleteTool: 'echo',
    })

    const repaired = []
    for await (const item of parseResponsesSse(
      makeStream(),
      new AbortController().signal,
      undefined,
      { repairTool: (name) => name === 'echo' },
    )) {
      repaired.push(item)
    }
    const calls = repaired.filter((i) => i.type === 'tool_call')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ tool: 'echo', args: { text: 'unfinished' } })
    const finish = repaired.find((i) => i.type === 'finish')
    expect(finish).not.toHaveProperty('stopReason', 'incomplete_tool_call')
    expect(finish).not.toHaveProperty('incompleteTool')
  })

  it('parseResponsesSse 非法 JSON 参数不会以 {_raw} 形式发出', async () => {
    const sse = [
      'event: response.output_item.added',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_4","call_id":"call_4","name":"echo"}}',
      '',
      'event: response.function_call_arguments.done',
      'data: {"type":"response.function_call_arguments.done","item_id":"fc_4","call_id":"call_4","arguments":"{\\"a\\":"}',
      '',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const items = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      items.push(item)
    }
    expect(items.filter((i) => i.type === 'tool_call')).toHaveLength(0)
    const finish = items.find((i) => i.type === 'finish')
    expect(finish).toMatchObject({
      stopReason: 'incomplete_tool_call',
      incompleteTool: 'echo',
    })
    expect(JSON.stringify(items)).not.toContain('_raw')
  })

  it('parseResponsesSse 解析 reasoning_summary 为 thinking', async () => {
    const sse = [
      'event: response.reasoning_summary_text.delta',
      'data: {"type":"response.reasoning_summary_text.delta","delta":"plan-a"}',
      '',
      'event: response.reasoning_text.delta',
      'data: {"type":"response.reasoning_text.delta","delta":"plan-b"}',
      '',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"answer"}',
      '',
    ].join('\n')

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })

    const items = []
    for await (const item of parseResponsesSse(stream, new AbortController().signal)) {
      items.push(item)
    }
    expect(
      items.filter((i) => i.type === 'thinking').map((i) => (i as { text: string }).text),
    ).toEqual(['plan-a', 'plan-b'])
    expect(items.find((i) => i.type === 'text')).toMatchObject({ text: 'answer' })
  })
})

describe('model settings passthrough (F25)', () => {
  it('maxOutputTokens overrides request output caps', () => {
    const chat = buildOpenAiChatRequestBody({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 8192,
    })
    expect(chat.max_tokens).toBe(8192)
    const responses = buildResponsesBody(
      'm',
      0.2,
      [{ role: 'user', content: 'hi' }],
      undefined,
      undefined,
      undefined,
      undefined,
      2048,
    )
    expect(responses.max_output_tokens).toBe(2048)
    const anthropic = buildAnthropicBody(
      'm',
      0.2,
      [{ role: 'user', content: 'hi' }],
      undefined,
      undefined,
      undefined,
      undefined,
      4096,
    )
    expect(anthropic.max_tokens).toBe(4096)
    const invalid = buildOpenAiChatRequestBody({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 0,
    })
    expect(invalid).not.toHaveProperty('max_tokens')
  })

  it('reasoningEnabled=false suppresses reasoning/thinking fields even with an effort', () => {
    const body = buildOpenAiChatRequestBody({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      presetId: 'vllm',
      baseUrl: 'http://127.0.0.1:8000/v1',
      reasoningEffort: 'high',
      reasoningEnabled: false,
    })
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(body).not.toHaveProperty('thinking')
    expect(body).not.toHaveProperty('chat_template_kwargs')
    expect(body.temperature).toBe(0.2)

    const responses: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_responses',
        reasoningEnabled: false,
      },
      responses,
      'high',
    )
    expect(responses).not.toHaveProperty('reasoning')
  })

  it('reasoningEffortMap overrides the upstream effort for the selected dialect', () => {
    const chat = buildOpenAiChatRequestBody({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      reasoningDialect: 'openai_chat_deepseek',
      reasoningEffort: 'high',
      reasoningEffortMap: { high: 'max' },
    })
    expect(chat.thinking).toEqual({ type: 'enabled' })
    expect(chat.reasoning_effort).toBe('max')

    const responses: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_responses',
        reasoningEffortMap: { medium: 'minimal' },
      },
      responses,
      'medium',
    )
    expect(responses.reasoning).toEqual({ effort: 'minimal', summary: 'auto' })
  })

  it('explicit reasoningDialect is honored', () => {
    const body = buildOpenAiChatRequestBody({
      model: 'group/stable',
      messages: [{ role: 'user', content: 'hi' }],
      baseUrl: 'http://127.0.0.1:3425',
      reasoningDialect: 'openai_chat_deepseek',
      reasoningEffort: 'low',
    })
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(body.reasoning_effort).toBe('low')
  })
})

describe('openai_chat SSE EOF buffer (F29)', () => {
  it('consumes a final event without a trailing newline', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"echo","arguments":"{\\"text\\":\\"tail\\"}"}}]}}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      'data: [DONE]',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const items = []
    for await (const item of parseOpenAiSse(stream, new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toEqual([
      { type: 'tool_call', tool: 'echo', args: { text: 'tail' }, callId: 'call_9' },
      { type: 'finish', end: 'done', stopReason: 'tool_calls' },
    ])
  })

  it('consumes a last usage/finish line with no newline at EOF', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}',
    ].join('\n')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse))
        controller.close()
      },
    })
    const items = []
    for await (const item of parseOpenAiSse(stream, new AbortController().signal)) {
      items.push(item)
    }
    expect(items).toContainEqual({ type: 'text', text: 'ok' })
    expect(items).toContainEqual({ type: 'usage', promptTokens: 3, completionTokens: 2 })
    expect(items.find((i) => i.type === 'finish')).toEqual({
      type: 'finish',
      end: 'eof',
      stopReason: 'stop',
    })
  })
})

describe('cc-switch preset import', () => {
  it('DeepSeek Chat 预设为 openai_chat', () => {
    const p = getPresetById('deepseek-chat')
    expect(p?.wireFormat).toBe('openai_chat')
    expect(p?.baseUrl).toContain('deepseek.com')
  })

  it('importCcSwitchClaudePreset 归一化 env', () => {
    const p = importCcSwitchClaudePreset({
      name: 'Test',
      websiteUrl: 'https://x.com',
      settingsConfig: {
        env: { ANTHROPIC_BASE_URL: 'https://api.test/v1', ANTHROPIC_MODEL: 'm1' },
        api_format: 'openai_chat',
      },
    })
    expect(p.defaultModel).toBe('m1')
    expect(inferAuthStrategy({ wireFormat: p.wireFormat, baseUrl: p.baseUrl })).toBe('bearer')
  })
})
