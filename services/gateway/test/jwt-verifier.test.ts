// JwtVerifier 单测：覆盖有效 access、refresh 被拒、伪造、缺字段。
import { describe, expect, it } from 'vitest'
import jwt from 'jsonwebtoken'
import { InvalidTokenError, JwtVerifier } from '../src/business/jwt-verifier'

const SECRET = 'gw-test-secret-with-enough-entropy-aaaaaaaaaaaa'
const verifier = new JwtVerifier(SECRET)

function sign(payload: object, type: 'access' | 'refresh' = 'access', ttl = '15m'): string {
  return jwt.sign({ ...payload, type }, SECRET, { expiresIn: ttl })
}

describe('JwtVerifier', () => {
  it('有效 access token 返回身份', () => {
    const token = sign({ sub: 'u1', email: 'a@b.com' })
    expect(verifier.verify(token)).toEqual({ sub: 'u1', email: 'a@b.com' })
  })

  it('refresh 类型被拒（只能用 access 鉴权）', () => {
    const token = sign({ sub: 'u1', email: 'a@b.com' }, 'refresh', '7d')
    expect(() => verifier.verify(token)).toThrow(InvalidTokenError)
  })

  it('伪造/篡改 token 被拒', () => {
    expect(() => verifier.verify('not.a.jwt')).toThrow(InvalidTokenError)
    const forged = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'access' }, 'wrong-secret')
    expect(() => verifier.verify(forged)).toThrow(InvalidTokenError)
  })

  it('缺 sub/email 被拒', () => {
    const token = jwt.sign({ type: 'access' }, SECRET)
    expect(() => verifier.verify(token)).toThrow(InvalidTokenError)
  })

  it('过期 token 被拒', () => {
    const token = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'access' }, SECRET, {
      expiresIn: '-1s',
    })
    expect(() => verifier.verify(token)).toThrow(InvalidTokenError)
  })
})
