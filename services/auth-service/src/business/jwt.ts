// JWT 签发/校验（单一职责：仅做编码解码，不含业务）。
// access token 携带用户身份用于鉴权；refresh token 仅用于换发，不用于鉴权请求。
import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'
import { layerLogger } from '../shared/logger'

const log = layerLogger('Jwt', 'auth', 'basic')

export type TokenType = 'access' | 'refresh'

export interface JwtPayload {
  sub: string
  email: string
  type: TokenType
  jti: string
}

export class JwtError extends Error {
  constructor(
    public readonly reason: 'expired' | 'invalid' | 'wrong_type',
    message: string,
  ) {
    super(message)
    this.name = 'JwtError'
  }
}

export function signToken(
  payload: Omit<JwtPayload, 'type' | 'jti'>,
  type: TokenType,
  secret: string,
  ttl: string,
): string {
  const startedAt = Date.now()
  // jti：每张令牌唯一 ID，保证同秒签发同 claims 的令牌也不重复（refresh 轮换可观测）。
  const jti = randomUUID()
  log.debug({ event: 'jwt.sign.start', type, sub: payload.sub }, 'token sign start')
  const token = jwt.sign({ ...payload, type, jti }, secret, {
    expiresIn: ttl as jwt.SignOptions['expiresIn'],
  })
  log.debug(
    { event: 'jwt.sign.done', type, sub: payload.sub, ms: Date.now() - startedAt },
    'token sign done',
  )
  return token
}

export function verifyToken(token: string, secret: string, expectedType: TokenType): JwtPayload {
  const startedAt = Date.now()
  log.debug({ event: 'jwt.verify.start', type: expectedType }, 'token verify start')
  let decoded: unknown
  try {
    decoded = jwt.verify(token, secret)
  } catch (err) {
    const reason = err instanceof jwt.TokenExpiredError ? 'expired' : 'invalid'
    log.warn(
      {
        event: 'jwt.verify.failed',
        type: expectedType,
        reason,
        err: err instanceof Error ? err.message : String(err),
      },
      'token verify failed',
    )
    if (err instanceof jwt.TokenExpiredError) {
      throw new JwtError('expired', 'token expired')
    }
    throw new JwtError('invalid', 'invalid token')
  }
  if (typeof decoded !== 'object' || decoded === null) {
    log.warn(
      { event: 'jwt.verify.failed', type: expectedType, reason: 'malformed' },
      'token verify failed',
    )
    throw new JwtError('invalid', 'malformed payload')
  }
  const payload = decoded as Partial<JwtPayload>
  if (payload.type !== expectedType) {
    log.warn(
      { event: 'jwt.verify.failed', type: expectedType, reason: 'wrong_type' },
      'token verify failed',
    )
    throw new JwtError('wrong_type', `expected ${expectedType}, got ${payload.type ?? 'none'}`)
  }
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    log.warn(
      { event: 'jwt.verify.failed', type: expectedType, reason: 'missing_fields' },
      'token verify failed',
    )
    throw new JwtError('invalid', 'missing sub/email')
  }
  log.debug(
    { event: 'jwt.verify.done', type: expectedType, sub: payload.sub, ms: Date.now() - startedAt },
    'token verify done',
  )
  return payload as JwtPayload
}
