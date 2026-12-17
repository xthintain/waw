import { describe, expect, it } from 'vitest'
import { parseAnthropicSse } from '../src/wire/anthropic-messages'
import { parseOpenAiSse } from '../src/wire/openai-chat'
import { parseResponsesSse } from '../src/wire/openai-responses'
import {
  MAX_SSE_BUFFER_CHARS,
  readResponseTextBounded,
  SseBufferLimitError,
} from '../src/wire/read-bounded'

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _item of stream) {
    // consume
  }
}

function unterminatedHugeStream(): {
  stream: ReadableStream<Uint8Array>
  isCancelled: () => boolean
} {
  let cancelled = false
  const huge = new TextEncoder().encode('a'.repeat(MAX_SSE_BUFFER_CHARS + 64))
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(huge)
    },
    cancel() {
      cancelled = true
    },
  })
  return { stream, isCancelled: () => cancelled }
}

describe('readResponseTextBounded', () => {
  it('stops at the byte cap and cancels the reader', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(64 * 1024)))
      },
      cancel() {
        cancelled = true
      },
    })
    const res = new Response(stream)
    const text = await readResponseTextBounded(res, 128)
    expect(text.length).toBe(128)
    expect(cancelled).toBe(true)
  })

  it('returns the full body when under the cap', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello '))
        controller.enqueue(new TextEncoder().encode('世界'))
        controller.close()
      },
    })
    const text = await readResponseTextBounded(new Response(stream), 1024)
    expect(text).toBe('hello 世界')
  })

  it('returns empty text for a bodyless response', async () => {
    expect(await readResponseTextBounded(new Response(null), 1024)).toBe('')
  })
})

describe('SSE parser buffer caps', () => {
  it('openai_chat aborts an unterminated oversized SSE buffer', async () => {
    const big = unterminatedHugeStream()
    await expect(drain(parseOpenAiSse(big.stream, new AbortController().signal))).rejects.toThrow(
      SseBufferLimitError,
    )
    expect(big.isCancelled()).toBe(true)
  })

  it('anthropic aborts an unterminated oversized SSE buffer', async () => {
    const big = unterminatedHugeStream()
    await expect(
      drain(parseAnthropicSse(big.stream, new AbortController().signal)),
    ).rejects.toThrow(SseBufferLimitError)
    expect(big.isCancelled()).toBe(true)
  })

  it('responses aborts an unterminated oversized SSE buffer', async () => {
    const big = unterminatedHugeStream()
    await expect(
      drain(parseResponsesSse(big.stream, new AbortController().signal)),
    ).rejects.toThrow(SseBufferLimitError)
    expect(big.isCancelled()).toBe(true)
  })
})
