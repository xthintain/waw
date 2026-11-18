/**
 * What happens when an Anthropic-wire stream ends.
 *
 * A gateway may close the socket before `message_stop`. The old parser only
 * emitted accumulated tool calls on that terminator, so a cut after a complete
 * `tool_use` block looked exactly like a model that answered with text and
 * stopped — the silent pause the TUI's run ledger could not explain. These
 * cases pin down three outcomes: complete calls survive an EOF, an incomplete
 * call is dropped (and reported on the finish item so the run loop can ask the
 * model again), and the `finish` item says which happened.
 */
import { describe, expect, it } from 'vitest'
import { parseAnthropicSse } from '../src/wire/anthropic-messages'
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

const TOOL_USE_HEAD = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":10}}}',
  '',
  'event: content_block_start',
  'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"shell::exec"}}',
  '',
].join('\n')

const TOOL_ARGS = [
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":\\"ls\\"}"}}',
  '',
  'event: content_block_stop',
  'data: {"type":"content_block_stop","index":1}',
  '',
].join('\n')

const STOP = [
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":5}}',
  '',
  'event: message_stop',
  'data: {"type":"message_stop"}',
  '',
].join('\n')

describe('anthropic stream end', () => {
  it('emits tool calls and the finish item on message_stop', async () => {
    const items = await collect(
      parseAnthropicSse(
        sseStream(TOOL_USE_HEAD + '\n' + TOOL_ARGS + '\n' + STOP),
        new AbortController().signal,
      ),
    )
    expect(items.find((i) => i.type === 'tool_call')).toMatchObject({
      tool: 'shell::exec',
      args: { command: 'ls' },
      callId: 'toolu_1',
    })
    expect(items.find((i) => i.type === 'finish')).toEqual({
      type: 'finish',
      end: 'message_stop',
      stopReason: 'tool_use',
    })
  })

  it('keeps a complete tool call when the stream closes without message_stop', async () => {
    const items = await collect(
      parseAnthropicSse(sseStream(TOOL_USE_HEAD + '\n' + TOOL_ARGS), new AbortController().signal),
    )
    expect(items.filter((i) => i.type === 'tool_call')).toHaveLength(1)
    expect(items.find((i) => i.type === 'finish')).toMatchObject({ end: 'eof' })
  })

  it('drops a tool call whose arguments were cut off and marks the finish', async () => {
    const raw = [
      TOOL_USE_HEAD + '\n',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":"}}',
      '',
    ].join('\n')
    const items = await collect(parseAnthropicSse(sseStream(raw), new AbortController().signal))
    expect(items.filter((i) => i.type === 'tool_call')).toEqual([])
    expect(items.find((i) => i.type === 'finish')).toEqual({
      type: 'finish',
      end: 'eof',
      stopReason: 'incomplete_tool_call',
      // Named so the retry prompt can say WHICH call was malformed.
      incompleteTool: 'shell::exec',
    })
  })

  it('marks a message_stop whose last tool call was still being written', async () => {
    const raw = [
      TOOL_USE_HEAD + '\n',
      'event: content_block_delta',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":"}}',
      '',
      STOP,
    ].join('\n')
    const items = await collect(parseAnthropicSse(sseStream(raw), new AbortController().signal))
    expect(items.filter((i) => i.type === 'tool_call')).toEqual([])
    expect(items.find((i) => i.type === 'finish')).toEqual({
      type: 'finish',
      end: 'message_stop',
      stopReason: 'incomplete_tool_call',
      incompleteTool: 'shell::exec',
    })
  })

  it('turns a provider error event into a failure instead of a quiet stop', async () => {
    const raw = [
      'event: error',
      'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      '',
    ].join('\n')
    await expect(
      collect(parseAnthropicSse(sseStream(raw), new AbortController().signal)),
    ).rejects.toThrow(/Overloaded/)
  })
})
