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

  it('parseResponsesSse 解析 output_text 与 function_call', async () => {
    const sse = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"Hello"}',
      '',
      'event: response.output_item.added',
      'data: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"call_1","name":"echo"}}',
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
    expect(items.find((i) => i.type === 'tool_call')).toMatchObject({
      tool: 'echo',
      callId: 'call_1',
    })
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
