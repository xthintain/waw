/**
 * Retrying one LLM request after the provider dropped it.
 *
 * Providers cut streams for reasons that are gone a few seconds later: an
 * upstream timeout, a relay resetting the socket, a 5xx from the gateway. Until
 * now any such error ended the whole run, even when the request had produced
 * nothing the user could see.
 *
 * The retry lives at the RUNNER's model turn (not inside the wire parser),
 * because only the runner knows what has already been committed: text blocks are
 * held until the turn ends, so a failed attempt can be discarded and re-issued
 * without duplicating anything on screen. Only non-retryable errors (auth,
 * malformed request, context length, protocol mismatch) skip the retry.
 */

/** Retries AFTER the first failure. Five reconnects, matching the UI contract. */
export const LLM_RETRY_ATTEMPTS = 5

/** First wait before a retry. */
export const LLM_RETRY_BASE_MS = 3_000

/** No wait ever exceeds this, however many retries are spent. */
export const LLM_RETRY_MAX_MS = 30_000

/** Wait before retry `retry` (1-based): 3s, 6s, 12s, 24s, 30s. */
export function llmRetryDelayMs(retry: number): number {
  return Math.min(LLM_RETRY_BASE_MS * 2 ** Math.max(0, retry - 1), LLM_RETRY_MAX_MS)
}

/**
 * Errors worth re-issuing the same request for: transport cuts and provider-side
 * failures. A 401 will still be a 401, and an oversized request will still be
 * oversized, so retrying those only delays the inevitable.
 */
const NON_RETRYABLE =
  /(invalid_request_error|authentication_error|permission_error|not_found_error|context_length|model_not_found|unsupported wire format|wire format not implemented|aborted)/i

const RETRYABLE =
  /(api_error|overloaded_error|rate_limit|connection lost|timed out|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|socket hang up|fetch failed|other side closed|network error)/i

/** The HTTP status an error message reports (`LLM request failed: 502 …`). */
const HTTP_STATUS = /(?:failed|error)[^0-9]{0,16}(\d{3})\b/i

export function isRetryableLlmError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === 'AbortError') return false
  const message = err.message
  if (NON_RETRYABLE.test(message)) return false
  const status = Number(HTTP_STATUS.exec(message)?.[1])
  if (status >= 100) return status === 408 || status === 409 || status === 429 || status >= 500
  return RETRYABLE.test(message)
}

/** A policy the runner honours; tests inject `wait` to skip real sleeping. */
export interface LlmRetryPolicy {
  /** Retries after the first failure (default `LLM_RETRY_ATTEMPTS`). */
  attempts?: number
  /** Wait before retry `retry` (1-based). Default `llmRetryDelayMs`. */
  delayMs?: (retry: number) => number
  /** Sleep, waking early when the run is cancelled. Default `waitForRetry`. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
}

export interface ResolvedLlmRetry {
  attempts: number
  delayMs: (retry: number) => number
  wait: (ms: number, signal: AbortSignal) => Promise<void>
}

export function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

export function resolveLlmRetry(policy?: LlmRetryPolicy): ResolvedLlmRetry {
  return {
    attempts: policy?.attempts ?? LLM_RETRY_ATTEMPTS,
    delayMs: policy?.delayMs ?? llmRetryDelayMs,
    wait: policy?.wait ?? waitForRetry,
  }
}
