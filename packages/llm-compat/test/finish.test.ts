import { describe, expect, it } from 'vitest'
import { classifyLlmFinish } from '../src/finish'
import { stripLegacyTurnEndPrompts } from '../src/strip-turn-end'
import { parseResponsesSse } from '../src/wire/openai-responses'
import type { LlmStreamItem } from '../src/types'

describe('classifyLlmFinish', () => {
  it('reads each provider dialect as the same few decisions', () => {
    // Normal ends: the model chose to stop.
    for (const [end, stopReason] of [
      ['message_stop', 'end_turn'],
      ['done', 'stop'],
      ['completed', 'completed'],
      ['message_stop', 'stop_sequence'],
    ] as const) {
      expect(classifyLlmFinish({ end, stopReason }), `${end}/${stopReason}`).toBe('end')
    }

    // Output budget / context window: resumable.
    for (const stopReason of [
      'max_tokens',
      'length',
      'max_output_tokens',
      'incomplete',
      'model_context_window_exceeded',
    ]) {
      expect(classifyLlmFinish({ end: 'message_stop', stopReason })).toBe('truncated')
    }

    // Anthropic server-tool pause: continue transparently.
    expect(classifyLlmFinish({ end: 'message_stop', stopReason: 'pause_turn' })).toBe('paused')

    // Refusals and safety filters are final, not retryable.
    for (const stopReason of ['refusal', 'content_filter', 'content_filtered', 'safety']) {
      expect(classifyLlmFinish({ end: 'done', stopReason })).toBe('blocked')
    }
  })

  it('treats a socket that closed before the terminator as broken', () => {
    expect(classifyLlmFinish({ end: 'eof', stopReason: 'end_turn' })).toBe('broken')
    expect(classifyLlmFinish({ end: 'eof' })).toBe('broken')
  })

  it('treats a missing finish item as a normal end, so gateways cannot cause retry loops', () => {
    expect(classifyLlmFinish(undefined)).toBe('end')
  })

  it('treats a cut tool call as its own class, whatever else arrived', () => {
    // The run loop must drop the whole round and ask again — even when complete
    // calls preceded the cut one, and even when the wire ended cleanly.
    expect(classifyLlmFinish({ end: 'message_stop', stopReason: 'incomplete_tool_call' })).toBe(
      'incomplete',
    )
    expect(
      classifyLlmFinish(
        { end: 'message_stop', stopReason: 'incomplete_tool_call' },
        { sawToolCalls: true },
      ),
    ).toBe('incomplete')
    expect(classifyLlmFinish({ end: 'eof', stopReason: 'incomplete_tool_call' })).toBe('incomplete')
  })

  it('executes complete tool calls even when the stream closed early', () => {
    // The wire only emits a tool call whose arguments parsed in full; running it
    // is what the model asked for. A `tool_use` claim with no surviving call is
    // a lost call, not an empty turn.
    expect(classifyLlmFinish({ end: 'eof' }, { sawToolCalls: true })).toBe('tool_use')
    expect(classifyLlmFinish({ end: 'message_stop', stopReason: 'tool_use' })).toBe('broken')
  })
})

describe('Responses incomplete turns', () => {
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

  it('carries the incomplete reason on the finish item instead of throwing', async () => {
    const raw = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"partial"}',
      '',
      'event: response.incomplete',
      'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}',
      '',
    ].join('\n')
    const items = await collect(parseResponsesSse(sseStream(raw), new AbortController().signal))
    expect(items).toContainEqual({ type: 'text', text: 'partial' })
    expect(items).toContainEqual({
      type: 'finish',
      end: 'completed',
      stopReason: 'max_tokens',
    })
  })

  it('reads an incomplete status reported only on response.completed', async () => {
    const raw = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"x"}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[]}}',
      '',
    ].join('\n')
    const items = await collect(parseResponsesSse(sseStream(raw), new AbortController().signal))
    expect(items).toContainEqual({
      type: 'finish',
      end: 'completed',
      stopReason: 'max_tokens',
    })
  })
})

describe('stripLegacyTurnEndPrompts', () => {
  it('drops old protocol nudges from a persisted conversation', () => {
    const messages = [
      { role: 'user' as const, content: '修一下并发上限' },
      { role: 'assistant' as const, content: '查完了。' },
      {
        role: 'user' as const,
        content: '<waw:protocol>本轮尚未输出结束契约 {"$waw":"turn_end"}。</waw:protocol>',
      },
      { role: 'assistant' as const, content: '收尾。' },
    ]
    expect(stripLegacyTurnEndPrompts(messages)).toBe(1)
    expect(messages.map((m) => m.content)).toEqual(['修一下并发上限', '查完了。', '收尾。'])
  })

  it('leaves a user message that merely mentions the tag alone', () => {
    const messages = [{ role: 'user' as const, content: '把 <waw:protocol> 解释一下' }]
    expect(stripLegacyTurnEndPrompts(messages)).toBe(0)
    expect(messages).toHaveLength(1)
  })
})
