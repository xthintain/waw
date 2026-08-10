// WS 握手鉴权：从握手 URL query 取 token 并校验 access token。
// 单一职责：解析 token + 校验，返回 userId；不含连接管理。
import jwt from 'jsonwebtoken'

export interface WsAuthUser {
  sub: string
  email: string
}

export class WsAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WsAuthError'
  }
}

/** 从 `?token=...` 或 `?access_token=...` 提取并校验。 */
export function verifyWsToken(url: string | undefined, secret: string): WsAuthUser {
  if (!url) {
    throw new WsAuthError('missing handshake url')
  }
  const token = extractQueryToken(url)
  if (!token) {
    throw new WsAuthError('missing token in handshake')
  }
  let decoded: unknown
  try {
    decoded = jwt.verify(token, secret)
  } catch {
    throw new WsAuthError('invalid or expired token')
  }
  const p = decoded as Partial<{ sub: string; email: string; type: string }>
  if (!p || p.type !== 'access' || typeof p.sub !== 'string' || typeof p.email !== 'string') {
    throw new WsAuthError('not a valid access token')
  }
  return { sub: p.sub, email: p.email }
}

function extractQueryToken(url: string): string | undefined {
  const qIndex = url.indexOf('?')
  if (qIndex < 0) {
    return undefined
  }
  const search = url.slice(qIndex + 1)
  for (const pair of search.split('&')) {
    const [k, v] = pair.split('=').map(safeDecode)
    if ((k === 'token' || k === 'access_token') && v) {
      return v
    }
  }
  return undefined
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
