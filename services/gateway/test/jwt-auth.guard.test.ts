// JwtAuthGuard 单测：@Public 放行、缺 token 拒绝、伪造拒绝、有效放行并挂 user。
import { describe, expect, it } from 'vitest'
import type { ExecutionContext } from '@nestjs/common'
import jwt from 'jsonwebtoken'
import { JwtAuthGuard } from '../src/shared/jwt-auth.guard'
import { JwtVerifier } from '../src/business/jwt-verifier'
import type { FastifyRequest } from 'fastify'

const SECRET = 'gw-test-secret-with-enough-entropy-aaaaaaaaaaaa'
const verifier = new JwtVerifier(SECRET)

// 模拟 Reflector：通过元数据控制是否 @Public
function makeReflector(isPublic: boolean) {
  return {
    getAllAndOverride: (_key: string, _targets: unknown[]) => isPublic,
  } as never
}

function makeContext(headers: Record<string, string>): ExecutionContext {
  const req = { headers } as FastifyRequest
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as never
}

describe('JwtAuthGuard', () => {
  it('@Public 路由直接放行', () => {
    const guard = new JwtAuthGuard(makeReflector(true), verifier)
    expect(guard.canActivate(makeContext({}))).toBe(true)
  })

  it('缺 Authorization 头拒绝', () => {
    const guard = new JwtAuthGuard(makeReflector(false), verifier)
    expect(() => guard.canActivate(makeContext({}))).toThrow(/missing bearer token/)
  })

  it('非 Bearer 格式拒绝', () => {
    const guard = new JwtAuthGuard(makeReflector(false), verifier)
    expect(() => guard.canActivate(makeContext({ authorization: 'Basic abc' }))).toThrow(
      /missing bearer/,
    )
  })

  it('伪造 token 拒绝', () => {
    const guard = new JwtAuthGuard(makeReflector(false), verifier)
    expect(() => guard.canActivate(makeContext({ authorization: 'Bearer not.a.jwt' }))).toThrow(
      /invalid or expired/,
    )
  })

  it('有效 token 放行并挂载 user', () => {
    const guard = new JwtAuthGuard(makeReflector(false), verifier)
    const token = jwt.sign({ sub: 'u1', email: 'a@b.com', type: 'access' }, SECRET)
    const ctx = makeContext({ authorization: `Bearer ${token}` })
    expect(guard.canActivate(ctx)).toBe(true)
    const req = ctx.switchToHttp().getRequest<FastifyRequest>()
    expect(req.user).toEqual({ sub: 'u1', email: 'a@b.com' })
  })
})
