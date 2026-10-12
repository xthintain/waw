// Access token 校验：WS 握手与 HTTP JWT 守卫共用。
import jwt from 'jsonwebtoken'
import { layerLogger } from './logger'

const log = layerLogger('access-token', 'auth', 'basic')

export interface AuthUser {
  sub: string
  email: string
}

export class AuthTokenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthTokenError'
  }
}

/** 校验 access JWT，返回用户。 */
export function verifyAccessToken(token: string, secret: string): AuthUser {
  let decoded: unknown
  try {
    decoded = jwt.verify(token, secret)
  } catch {
    log.warn({ event: 'access_token.verify_failed' }, 'access token verify failed')
    throw new AuthTokenError('invalid or expired token')
  }
  const p = decoded as Partial<{ sub: string; email: string; type: string }>
  if (!p || p.type !== 'access' || typeof p.sub !== 'string' || typeof p.email !== 'string') {
    log.warn({ event: 'access_token.invalid_payload' }, 'not a valid access token')
    throw new AuthTokenError('not a valid access token')
  }
  return { sub: p.sub, email: p.email }
}
