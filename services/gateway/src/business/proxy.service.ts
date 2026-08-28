// 转发服务：用 native fetch（Node 20+ 全局）转发到下游，不引入 axios（Q71 最少依赖）。
// requestId 透传：入站请求若有 x-request-id，转发时带给下游，保证全链路同一 id。
import { Injectable } from '@nestjs/common'
import type { Logger } from 'pino'
import { rootLogger } from '../shared/logger'

export interface ProxyResult {
  status: number
  body: unknown
}

@Injectable()
export class ProxyService {
  private readonly logger: Logger = rootLogger.child({ module: 'ProxyService' })

  async forward(
    baseUrl: string,
    path: string,
    method: string,
    body: unknown,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<ProxyResult> {
    const url = `${baseUrl}${path}`
    const init: RequestInit = { method, headers: sanitizeHeaders(headers) }
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      init.body = JSON.stringify(body)
      init.headers = { ...init.headers, 'content-type': 'application/json' }
    }
    this.logger.debug({ url, method }, 'proxy forward')
    const res = await fetch(url, init)
    const text = await res.text()
    let parsed: unknown = text
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        // 非 JSON：原样返回文本
      }
    }
    return { status: res.status, body: parsed }
  }
}

function sanitizeHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    // 不转发 host/content-length（fetch 自行处理），保留 authorization 等鉴权头
    if (v === undefined) continue
    if (k.toLowerCase() === 'host' || k.toLowerCase() === 'content-length') continue
    out[k] = Array.isArray(v) ? v.join(', ') : v
  }
  return out
}
