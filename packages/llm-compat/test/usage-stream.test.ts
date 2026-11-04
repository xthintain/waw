import { describe, expect, it } from 'vitest'
import { buildAnthropicBody, parseAnthropicSse } from '../src/wire/anthropic-messages'
import { buildOpenAiChatRequestBody, parseOpenAiSse } from '../src/wire/openai-chat'
import { parseResponsesSse } from '../src/wire/openai-responses'
import type { LlmStreamItem } from '../src/types'

function sseStream(raw: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(raw))
      controller.close()
    },
  })
}

async function collect(stream: AsyncIterable<LlmStreamItem>): Promise<LlmStreamItem[]> {
  const items: LlmStreamItem[] = []
  for await (const item of stream) items.push(item)
  return items
}

function usageOf(items: LlmStreamItem[]): LlmStreamItem | undefined {
  return items.find((item) => item.type === 'usage')
}

describe('provider token accounting', () => {
  it('openai_chat asks for the usage frame and reports it', async () => {
    const body = buildOpenAiChatRequestBody({ model: 'm', messages: [] })
    expect(body.stream_options).toEqual({ include_usage: true })

    const raw = [
      'data: {"choices":[{"delta":{"content":"你好"}}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":42}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const items = await collect(parseOpenAiSse(sseStream(raw), new AbortController().signal))
    expect(items.find((item) => item.type === 'text')).toMatchObject({ text: '你好' })
    expect(usageOf(items)).toEqual({ type: 'usage', promptTokens: 1200, completionTokens: 42 })
  })

  it('openai_chat accepts the Responses-style input/output names', async () => {
    const raw = [
      'data: {"choices":[],"usage":{"input_tokens":10,"output_tokens":2}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const items = await collect(parseOpenAiSse(sseStream(raw), new AbortController().signal))
    expect(usageOf(items)).toEqual({ type: 'usage', promptTokens: 10, completionTokens: 2 })
  })

  it('anthropic counts cached input and the final output count', async () => {
    const raw = [
      'event: message_start',
      'data: {"type":"message_start","message":{"usage":{"input_tokens":900,"cache_read_input_tokens":100}}}',
      '',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ].join('\n')
    const items = await collect(parseAnthropicSse(sseStream(raw), new AbortController().signal))
    expect(usageOf(items)).toEqual({ type: 'usage', promptTokens: 1000, completionTokens: 12 })
  })

  it('anthropic still reports usage when the stream closes without message_stop', async () => {
    const raw = [
      'event: message_start',
      'data: {"type":"message_start","message":{"usage":{"input_tokens":50}}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{},"usage":{"output_tokens":3}}',
      '',
      '',
    ].join('\n')
    const items = await collect(parseAnthropicSse(sseStream(raw), new AbortController().signal))
    expect(usageOf(items)).toEqual({ type: 'usage', promptTokens: 50, completionTokens: 3 })
  })

  it('openai_responses reads the terminal response usage', async () => {
    const raw = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"hi"}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"usage":{"input_tokens":700,"output_tokens":9},"output":[{"type":"message","content":[{"type":"output_text","text":"hi"}]}]}}',
      '',
    ].join('\n')
    const items = await collect(parseResponsesSse(sseStream(raw), new AbortController().signal))
    expect(items.filter((item) => item.type === 'text')).toHaveLength(1)
    expect(usageOf(items)).toEqual({ type: 'usage', promptTokens: 700, completionTokens: 9 })
  })

  it('anthropic body is unchanged by the usage work', () => {
    const body = buildAnthropicBody('m', 0.2, [{ role: 'user', content: 'x' }])
    expect(body.stream).toBe(true)
    expect(body).not.toHaveProperty('stream_options')
  })
})
