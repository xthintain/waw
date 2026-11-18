/**
 * A tool call whose arguments stop inside a string.
 *
 * Found in a real TUI session: DeepSeek-V4.1-Flash wrote a long, INVENTED
 * `description` field and ended the call at the end of the prose — no closing
 * quote, no brace — while still reporting `tool_use`. 13 of 13 dropped calls
 * had that shape. The prefix is unambiguous, so it may be closed; but only for
 * tools the caller whitelists, and only in this one shape.
 */
import { describe, expect, it } from 'vitest'
import { closeTruncatedJson } from '../src/wire/truncated-args'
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

const TRUNCATED = '{"todoId": "t2", "status": "completed", "description": "已完成：远端同步全部通过'

describe('closeTruncatedJson', () => {
  it('closes the open string and the object', () => {
    const closed = closeTruncatedJson(TRUNCATED)
    expect(closed).toBe(`${TRUNCATED}"}`)
    expect(JSON.parse(closed!)).toMatchObject({ todoId: 't2', status: 'completed' })
  })

  it('closes nested containers', () => {
    const closed = closeTruncatedJson('{"a": {"b": [1, 2, "x')
    expect(JSON.parse(closed!)).toEqual({ a: { b: [1, 2, 'x'] } })
  })

  it('keeps escaped quotes inside the string intact', () => {
    const closed = closeTruncatedJson('{"command": "echo \\"hi\\" && ls')
    expect(JSON.parse(closed!)).toEqual({ command: 'echo "hi" && ls' })
  })

  it('refuses a payload that is NOT inside a string', () => {
    // `{"command":` could become an empty command, `{"a": 1,` could become a
    // second field — inventing either is how a half-written call runs.
    expect(closeTruncatedJson('{"command":')).toBeNull()
    expect(closeTruncatedJson('{"a": 1,')).toBeNull()
    expect(closeTruncatedJson('{"a": "ok"}')).toBeNull()
    expect(closeTruncatedJson('')).toBeNull()
  })

  it('refuses a half-written escape', () => {
    expect(closeTruncatedJson('{"a": "x\\')).toBeNull()
    expect(closeTruncatedJson('{"a": "x\\u12')).toBeNull()
  })
})

describe('the Anthropic wire and a truncated tool call', () => {
  const payload = JSON.stringify(TRUNCATED)
  const RAW = [
    'event: message_start',
    'data: {"type":"message_start","message":{"usage":{"input_tokens":10}}}',
    '',
    'event: content_block_start',
    'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"cmd-plan-update_todo"}}',
    '',
    'event: content_block_delta',
    `data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":${payload}}}`,
    '',
    'event: content_block_stop',
    'data: {"type":"content_block_stop","index":1}',
    '',
    'event: message_delta',
    'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
    '',
    'event: message_stop',
    'data: {"type":"message_stop"}',
    '',
  ].join('\n')

  const decode = (n: string): string => n.replace(/^cmd-plan-/, 'cmd::plan::')

  it('drops the call and names it on the finish item by default', async () => {
    const items = await collect(
      parseAnthropicSse(sseStream(RAW), new AbortController().signal, decode),
    )
    expect(items.filter((i) => i.type === 'tool_call')).toEqual([])
    const finish = items.find((i) => i.type === 'finish')
    expect(finish).toMatchObject({
      stopReason: 'incomplete_tool_call',
      incompleteTool: 'cmd::plan::update_todo',
    })
  })

  it('closes the arguments when the caller allows this tool', async () => {
    const items = await collect(
      parseAnthropicSse(sseStream(RAW), new AbortController().signal, decode, {
        repairTool: (name) => name === 'cmd::plan::update_todo',
      }),
    )
    const call = items.find((i) => i.type === 'tool_call')
    expect(call).toMatchObject({ tool: 'cmd::plan::update_todo', callId: 'toolu_1' })
    expect((call as { args: Record<string, unknown> }).args).toMatchObject({
      todoId: 't2',
      status: 'completed',
    })
    const finish = items.find((i) => i.type === 'finish')
    expect(finish).not.toHaveProperty('stopReason', 'incomplete_tool_call')
  })

  it('still drops it when the predicate says no', async () => {
    const items = await collect(
      parseAnthropicSse(sseStream(RAW), new AbortController().signal, decode, {
        repairTool: () => false,
      }),
    )
    expect(items.filter((i) => i.type === 'tool_call')).toEqual([])
  })
})
