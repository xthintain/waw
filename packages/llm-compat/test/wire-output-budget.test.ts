import { describe, expect, it } from 'vitest'
import { buildAnthropicBody, parseAnthropicSse } from '../src/wire/anthropic-messages'
import { buildResponsesBody } from '../src/wire/responses-request'
import { MAX_OUTPUT_TOKENS } from '../src/limits'

function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.join('\n')))
      controller.close()
    },
  })
}

async function collect(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const items: unknown[] = []
  for await (const item of stream) items.push(item)
  return items
}

describe('output budget', () => {
  it('builds requests with the raised cap instead of 8192', () => {
    const anthropic = buildAnthropicBody('m', 0.2, [{ role: 'user', content: 'hi' }])
    expect(anthropic.max_tokens).toBe(MAX_OUTPUT_TOKENS)
    expect(MAX_OUTPUT_TOKENS).toBe(393_216)

    const responses = buildResponsesBody('m', 0.2, [{ role: 'user', content: 'hi' }])
    expect(responses.max_output_tokens).toBe(MAX_OUTPUT_TOKENS)
  })

  it('reports a max_tokens stop as a finish reason, not a failed stream', async () => {
    // The protocol terminated normally; the budget is the reason. The run loop
    // decides whether to resume (classifyLlmFinish), so the wire must not throw.
    const sse = [
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"still thinking"}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":32000}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ]
    const items = await collect(parseAnthropicSse(sseStream(sse), new AbortController().signal))
    expect(items).toContainEqual({
      type: 'finish',
      end: 'message_stop',
      stopReason: 'max_tokens',
    })
  })

  it('keeps a normal Anthropic end_turn quiet', async () => {
    const sse = [
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"done"}}',
      '',
      'event: message_delta',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
      '',
      'event: message_stop',
      'data: {"type":"message_stop"}',
      '',
    ]
    const items = await collect(parseAnthropicSse(sseStream(sse), new AbortController().signal))
    expect(items).toEqual([
      { type: 'text', text: 'done' },
      { type: 'finish', end: 'message_stop', stopReason: 'end_turn' },
    ])
  })
})
