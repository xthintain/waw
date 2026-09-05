import { describe, expect, it } from 'vitest'
import { ClientLogController } from '../src/api/client-log.controller'

type Request = { ip: string; user?: { sub: string }; headers?: Record<string, string> }

function request(userId?: string): Request {
  return { ip: '127.0.0.1', user: userId ? { sub: userId } : undefined }
}

describe('ClientLogController', () => {
  it('uses JWT identity instead of client supplied userId and only returns own events', () => {
    const controller = new ClientLogController({
      verify: () => ({ sub: 'trusted-user', email: 'trusted@example.test' }),
    } as never)
    const accepted = controller.receive(
      {
        level: 'error',
        module: 'browser',
        msg: 'boom',
        userId: 'forged-user',
        stack: 'Error: boom\nsecret-token=never-log-me',
        source: 'https://example.test/app.js?token=secret',
      },
      'Bearer valid-token',
      request() as never,
    )
    expect(accepted).toEqual({ ok: true, accepted: 1 })
    const own = controller.list(request('trusted-user') as never).events
    expect(own).toHaveLength(1)
    expect(own[0]).toMatchObject({ userId: 'trusted-user', level: 'error', module: 'browser' })
    expect(own[0]?.source).toBe('https://example.test/app.js')
    expect(own[0]?.stack).not.toContain('never-log-me')
    expect(controller.list(request('forged-user') as never).events).toEqual([])
  })

  it('drops malformed entries and rejects oversized batches', () => {
    const controller = new ClientLogController({ verify: () => ({ sub: 'u1' }) } as never)
    expect(controller.receive({ arbitrary: true }, undefined, request() as never)).toEqual({
      ok: true,
      accepted: 0,
    })
    expect(() =>
      controller.receive(
        Array.from({ length: 21 }, () => ({ level: 'error', msg: 'x' })),
        undefined,
        request() as never,
      ),
    ).toThrow(/1-20 entries/)
  })
})
