// WS 握手鉴权单测：有效 token、缺 token、伪造、refresh 类型、无 url。
import { describe, expect, it } from 'vitest'
import jwt from 'jsonwebtoken'
import { WsAuthError, verifyWsToken } from '../src/shared/ws-auth'

const SECRET = 'agent-ws-test-secret-with-enough-entropy-aaaa'
function accessToken(sub = 'u1', email = 'a@b.com'): string {
  return jwt.sign({ sub, email, type: 'access' }, SECRET)
}

describe('verifyWsToken', () => {
  it('有效 token 返回用户', () => {
    const user = verifyWsToken(`/agent?token=${accessToken()}`, SECRET)
    expect(user).toEqual({ sub: 'u1', email: 'a@b.com' })
  })

  it('也接受 access_token 参数', () => {
    const user = verifyWsToken(`/agent?access_token=${accessToken('u2')}`, SECRET)
    expect(user.sub).toBe('u2')
  })

  it('缺 token 抛错', () => {
    expect(() => verifyWsToken('/agent', SECRET)).toThrow(WsAuthError)
    expect(() => verifyWsToken('/agent?foo=bar', SECRET)).toThrow(WsAuthError)
  })

  it('伪造 token 抛错', () => {
    expect(() => verifyWsToken('/agent?token=not.a.jwt', SECRET)).toThrow(WsAuthError)
    const wrong = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'access' }, 'wrong-secret')
    expect(() => verifyWsToken(`/agent?token=${wrong}`, SECRET)).toThrow(WsAuthError)
  })

  it('refresh 类型 token 被拒', () => {
    const refresh = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'refresh' }, SECRET)
    expect(() => verifyWsToken(`/agent?token=${refresh}`, SECRET)).toThrow(WsAuthError)
  })

  it('无 url 抛错', () => {
    expect(() => verifyWsToken(undefined, SECRET)).toThrow(WsAuthError)
  })

  it('URL 编码的 token 正确解码', () => {
    const tok = accessToken()
    // 模拟带其他参数与编码
    const url = `/agent?x=1&token=${encodeURIComponent(tok)}&y=2`
    expect(verifyWsToken(url, SECRET).sub).toBe('u1')
  })
})
