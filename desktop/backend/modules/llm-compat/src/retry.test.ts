import { describe, expect, it } from 'vitest'
import { WireFormatMismatchError } from './endpoint'
import {
  isRetryableLlmError,
  LLM_RETRY_ATTEMPTS,
  LLM_RETRY_BASE_MS,
  LLM_RETRY_MAX_MS,
  llmRetryDelayMs,
  resolveLlmRetry,
} from './retry'

describe('llm retry policy', () => {
  it('waits 3s, then doubles, never past 30s', () => {
    expect(Array.from({ length: 5 }, (_, i) => llmRetryDelayMs(i + 1))).toEqual([
      3000, 6000, 12000, 24000, 30000,
    ])
    expect(LLM_RETRY_BASE_MS).toBe(3000)
    expect(LLM_RETRY_MAX_MS).toBe(30000)
    expect(LLM_RETRY_ATTEMPTS).toBe(5)
  })

  it('defaults to five retries', () => {
    expect(resolveLlmRetry().attempts).toBe(5)
  })

  it('retries provider drops and upstream timeouts', () => {
    expect(
      isRetryableLlmError(
        new Error(
          'LLM stream error: 商汤小浣熊: connection lost mid-reply (The operation timed out.) (api_error)',
        ),
      ),
    ).toBe(true)
    expect(isRetryableLlmError(new Error('Anthropic LLM failed: 529 Overloaded'))).toBe(true)
    expect(isRetryableLlmError(new Error('LLM request failed: 429 Too Many Requests'))).toBe(true)
    expect(isRetryableLlmError(new Error('fetch failed'))).toBe(true)
    expect(isRetryableLlmError(new Error('read ECONNRESET'))).toBe(true)
  })

  it('leaves auth, bad requests, protocol mismatches and aborts alone', () => {
    expect(isRetryableLlmError(new Error('LLM request failed: 401 Unauthorized'))).toBe(false)
    expect(isRetryableLlmError(new Error('LLM request failed: 400 Bad Request'))).toBe(false)
    expect(isRetryableLlmError(new Error('context_length_exceeded'))).toBe(false)
    expect(
      isRetryableLlmError(new WireFormatMismatchError('openai_chat', 'openai_responses', 'x')),
    ).toBe(false)
    const abort = new Error('aborted')
    abort.name = 'AbortError'
    expect(isRetryableLlmError(abort)).toBe(false)
    expect(isRetryableLlmError('api_error')).toBe(false)
  })
})
