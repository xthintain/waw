import { describe, expect, it, vi } from 'vitest'
import { ingestBdyCoreLogLine } from '../src/business/bdy/bdy-core-logs'

function mockLog() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }
}

describe('ingestBdyCoreLogLine', () => {
  it('把 pino JSON 收成 remote 事件且不转发未知字段', () => {
    const log = mockLog()
    ingestBdyCoreLogLine(
      JSON.stringify({
        level: 30,
        msg: 'uploaded',
        event: 'bdy-core.sync.ok',
        requestId: 'req-1',
        op: 'sync.ok',
        blockId: 'node-1',
        module: 'timeline',
        access_token: 'secret-should-not-pass',
      }),
      log as never,
    )
    expect(log.info).toHaveBeenCalledTimes(1)
    const fields = log.info.mock.calls[0][0] as Record<string, unknown>
    expect(fields).toMatchObject({
      event: 'bdy-core.sync.ok',
      requestId: 'req-1',
      op: 'sync.ok',
      blockId: 'node-1',
      childModule: 'timeline',
    })
    expect(fields.access_token).toBeUndefined()
    expect(log.info.mock.calls[0][1]).toBe('uploaded')
  })

  it('转发同步诊断白名单字段且继续丢弃凭据', () => {
    const log = mockLog()
    ingestBdyCoreLogLine(
      JSON.stringify({
        level: 40,
        msg: 'application permission denied',
        event: 'bdy-core.sync.item.retry',
        phase: 'content_object_availability',
        errorKind: 'errno',
        errorCode: '-9',
        providerRequestId: 'baidu-request-1',
        httpStatus: 200,
        attempt: 2,
        nextRetryMs: 123456789,
        access_token: 'secret-should-not-pass',
        response_body: 'secret-should-not-pass',
      }),
      log as never,
    )
    const fields = log.warn.mock.calls[0][0] as Record<string, unknown>
    expect(fields).toMatchObject({
      phase: 'content_object_availability',
      errorKind: 'errno',
      errorCode: '-9',
      providerRequestId: 'baidu-request-1',
      httpStatus: 200,
      attempt: 2,
      nextRetryMs: 123456789,
    })
    expect(fields.access_token).toBeUndefined()
    expect(fields.response_body).toBeUndefined()
  })

  it('非 JSON 截断后记 warn', () => {
    const log = mockLog()
    ingestBdyCoreLogLine('not-json panic', log as never)
    expect(log.warn).toHaveBeenCalledWith({ event: 'bdy-core.stderr' }, 'not-json panic')
  })
})
