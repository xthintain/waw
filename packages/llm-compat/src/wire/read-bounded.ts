/** 有界读取上游响应 / 限制 SSE 缓冲的纯函数。 */

/** 单次 SSE 事件（未换行 buffer / 工具参数累积）允许的最大字符数。 */
export const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024

export class SseBufferLimitError extends Error {
  constructor(label: string) {
    super(`${label} exceeded ${MAX_SSE_BUFFER_CHARS} characters; aborted`)
    this.name = 'SseBufferLimitError'
  }
}

export function assertSseBufferLimit(text: string, label: string): void {
  if (text.length > MAX_SSE_BUFFER_CHARS) {
    throw new SseBufferLimitError(label)
  }
}

/**
 * 流式读取响应体，最多保留 maxBytes 字节；超限立即 cancel reader。
 *
 * 禁止先 `res.text()` 全量缓冲再截断：恶意 / 故障上游会给错误响应灌
 * 无界 body，在截断之前就把进程内存耗尽。
 */
export async function readResponseTextBounded(res: Response, maxBytes: number): Promise<string> {
  const body = res.body
  if (!body) return ''
  if (maxBytes <= 0) {
    await body.cancel().catch(() => undefined)
    return ''
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let cancelled = false
  const cancel = async (): Promise<void> => {
    if (cancelled) return
    cancelled = true
    await reader.cancel().catch(() => undefined)
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = maxBytes - total
      if (remaining <= 0) {
        await cancel()
        break
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        await cancel()
        break
      }
      chunks.push(value)
      total += value.byteLength
      if (total >= maxBytes) {
        await cancel()
        break
      }
    }
  } catch (err) {
    await cancel()
    throw err
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore
    }
  }
  if (total === 0) return ''
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(out)
}
