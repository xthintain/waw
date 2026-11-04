/** Fetch helpers shared by the GitHub and ClawHub channels. */

export const USER_AGENT = 'waw-tui-skill-hub'

/** The market answered 403/429: the UI should say "rate limited", not "no hits". */
export class MarketRateLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MarketRateLimitError'
  }
}

/** `fetch` with an abort timeout. A hung market must not hang the host. */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
}

/**
 * Read a response body while enforcing a byte cap.
 *
 * `content-length` is checked first (cheap refusal), then the stream is counted
 * again because a hostile or chunked server can omit or lie about the length.
 */
export async function readBodyCapped(
  res: Response,
  maxBytes: number,
  label: string,
): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label}过大（${mib(declared)} MB > 上限）`)
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error(`${label}超过上限 ${mib(maxBytes)} MB`)
    return buf
  }
  const chunks: Buffer[] = []
  let total = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.length
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`${label}超过上限 ${mib(maxBytes)} MB`)
      }
      chunks.push(Buffer.from(value))
    }
  }
  return Buffer.concat(chunks)
}

/** Numeric env override with a sane fallback (MB values in the env). */
export function envMb(name: string, fallbackMb: number): number {
  const n = Number(process.env[name] ?? '')
  return Number.isFinite(n) && n > 0 ? n : fallbackMb
}

/** Numeric env override in milliseconds. */
export function envMs(name: string, fallbackMs: number): number {
  const n = Number(process.env[name] ?? '')
  return Number.isFinite(n) && n > 0 ? n : fallbackMs
}

function mib(bytes: number): string {
  return String(Math.round((bytes / (1024 * 1024)) * 10) / 10)
}
