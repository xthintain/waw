import { createServer } from 'node:net'
import getPort from 'get-port'

export async function allocatePort(preferred?: number): Promise<number> {
  if (preferred && (await isPortFree(preferred))) return preferred
  return getPort({ port: preferred })
}

/**
 * 探活必须与真实监听地址一致：Windows 允许在 0.0.0.0 被占用时再把
 * 127.0.0.1 绑到同一端口，只探回环会误判端口空闲，随后 listen 失败。
 */
export const PROBE_HOST = '0.0.0.0'

export function isPortFree(port: number, host = PROBE_HOST): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.unref()
    server.once('error', () => resolve(false))
    server.listen(port, host, () => {
      server.close(() => resolve(true))
    })
  })
}

export async function waitForHttp(
  url: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 60_000
  const intervalMs = opts.intervalMs ?? 400
  const start = Date.now()
  let lastErr = ''
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.ok || res.status < 500) return
      lastErr = `HTTP ${res.status}`
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`waitForHttp timeout: ${url} (${lastErr})`)
}
