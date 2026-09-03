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

  it('非 JSON 截断后记 warn', () => {
    const log = mockLog()
    ingestBdyCoreLogLine('not-json panic', log as never)
    expect(log.warn).toHaveBeenCalledWith({ event: 'bdy-core.stderr' }, 'not-json panic')
  })
})
