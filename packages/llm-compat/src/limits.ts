/**
 * Output cap for wires that require an explicit maximum.
 *
 * There is no "unlimited" value in the Anthropic Messages protocol: max_tokens
 * is mandatory. 393_216 is the largest value the upstream provider accepts
 * (verified: 1_000_000 is rejected with "must be between 0 and 393216"), so it
 * works as the effective no-limit default. Thinking tokens count toward it.
 *
 * The parsers still surface `max_tokens` / `max_output_tokens` stop reasons so
 * a provider with a lower ceiling reports truncation instead of silently
 * ending the turn.
 */
export const MAX_OUTPUT_TOKENS = 393_216

/** 正整数输出上限；非法/缺省时返回 undefined。 */
export function validMaxOutputTokens(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const n = Math.floor(value)
  return n > 0 ? n : undefined
}

/** 请求体输出上限：模型配置的有效正整数优先，否则回退协议默认最大值。 */
export function resolveMaxOutputTokens(value: unknown): number {
  return validMaxOutputTokens(value) ?? MAX_OUTPUT_TOKENS
}

/**
 * How much of an HTTP error body reaches the user-facing message.
 *
 * The old 200-char cut landed mid-JSON and hid the provider/proxy explanation —
 * the exact part that tells the user whether the model name, endpoint or key is
 * wrong. Keep the body, but bound it so a multi-MB HTML error page cannot bloat
 * the event frame.
 */
export const HTTP_ERROR_BODY_LIMIT = 4_000

/** 读取非 2xx 响应体时的字节上限（UTF-8 多字节也足够覆盖 4000 字符）。 */
export const HTTP_ERROR_BODY_BYTES_LIMIT = 16_384

export function httpErrorBodyText(body: string): string {
  if (body.length <= HTTP_ERROR_BODY_LIMIT) return body
  return `${body.slice(0, HTTP_ERROR_BODY_LIMIT)}…（错误响应过长，已截断）`
}
