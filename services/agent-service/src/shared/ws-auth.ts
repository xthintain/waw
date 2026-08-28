// WS 握手鉴权：从握手 URL query 取 token 并校验 access token。
// 单一职责：解析 token + 校验，返回 userId；不含连接管理。
import { AuthTokenError, verifyAccessToken, type AuthUser } from './access-token'
import { layerLogger } from './logger'

const log = layerLogger('ws-auth', 'ws', 'basic')

export type WsAuthUser = AuthUser

export class WsAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WsAuthError'
  }
}

/** 从 `?token=...` 或 `?access_token=...` 提取并校验。 */
export function verifyWsToken(url: string | undefined, secret: string): WsAuthUser {
  if (!url) {
    log.warn({ err: 'missing handshake url' }, 'ws auth failed')
    throw new WsAuthError('missing handshake url')
  }
  const token = extractQueryToken(url)
  if (!token) {
    log.warn({ err: 'missing token in handshake' }, 'ws auth failed')
    throw new WsAuthError('missing token in handshake')
  }
  try {
    const user = verifyAccessToken(token, secret)
    log.debug({ userId: user.sub }, 'ws auth ok')
    return user
  } catch (err) {
    const msg = err instanceof AuthTokenError ? err.message : 'auth failed'
    log.warn({ err: msg }, 'ws auth failed')
    throw new WsAuthError(msg)
  }
}

/** 导出供连接时缓存，便于服务端代拉上传附件。 */
export function extractWsAccessToken(url: string | undefined): string | undefined {
  if (!url) return undefined
  return extractQueryToken(url)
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
