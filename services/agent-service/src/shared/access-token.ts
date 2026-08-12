// Access token 校验：WS 握手与 HTTP JWT 守卫共用。
import jwt from 'jsonwebtoken'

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
    throw new AuthTokenError('invalid or expired token')
  }
  const p = decoded as Partial<{ sub: string; email: string; type: string }>
  if (!p || p.type !== 'access' || typeof p.sub !== 'string' || typeof p.email !== 'string') {
    throw new AuthTokenError('not a valid access token')
  }
  return { sub: p.sub, email: p.email }
}
