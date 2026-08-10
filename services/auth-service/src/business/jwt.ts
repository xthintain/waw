// JWT 签发/校验（单一职责：仅做编码解码，不含业务）。
// access token 携带用户身份用于鉴权；refresh token 仅用于换发，不用于鉴权请求。
import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'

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
  // jti：每张令牌唯一 ID，保证同秒签发同 claims 的令牌也不重复（refresh 轮换可观测）。
  return jwt.sign({ ...payload, type, jti: randomUUID() }, secret, {
    expiresIn: ttl as jwt.SignOptions['expiresIn'],
  })
}

export function verifyToken(token: string, secret: string, expectedType: TokenType): JwtPayload {
  let decoded: unknown
  try {
    decoded = jwt.verify(token, secret)
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new JwtError('expired', 'token expired')
    }
    throw new JwtError('invalid', 'invalid token')
  }
  if (typeof decoded !== 'object' || decoded === null) {
    throw new JwtError('invalid', 'malformed payload')
  }
  const payload = decoded as Partial<JwtPayload>
  if (payload.type !== expectedType) {
    throw new JwtError('wrong_type', `expected ${expectedType}, got ${payload.type ?? 'none'}`)
  }
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    throw new JwtError('invalid', 'missing sub/email')
  }
  return payload as JwtPayload
}
