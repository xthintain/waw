// JWT 本地校验（单一职责）。
// 网关与 auth-service 共享 JWT_SECRET，本地验证 access token，避免每次请求回查 auth-service。
import jwt from 'jsonwebtoken'
import { createLogger } from '../shared/logger'

const log = createLogger('jwt-verifier')

export interface VerifiedUser {
  sub: string
  email: string
}

export class InvalidTokenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidTokenError'
  }
}

export class JwtVerifier {
  constructor(private readonly secret: string) {}

  verify(token: string): VerifiedUser {
    let decoded: unknown
    try {
      decoded = jwt.verify(token, this.secret)
    } catch (err) {
      log.warn(
        {
          layer: 'auth',
          err: err instanceof Error ? err.message : String(err),
          event: 'auth.jwt.verify.failed',
        },
        'jwt verify failed',
      )
      throw new InvalidTokenError('invalid or expired token')
    }
    const p = decoded as Partial<{ sub: string; email: string; type: string }>
    if (!p || p.type !== 'access' || typeof p.sub !== 'string' || typeof p.email !== 'string') {
      log.warn({ layer: 'auth', event: 'auth.jwt.invalid' }, 'not a valid access token')
      throw new InvalidTokenError('not a valid access token')
    }
    return { sub: p.sub, email: p.email }
  }
}
