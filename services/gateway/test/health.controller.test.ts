import { describe, expect, it } from 'vitest'
import { HealthController } from '../src/api/health.controller'

describe('HealthController', () => {
  it('returns ok status with the request id', () => {
    const controller = new HealthController()
    const fakeReq = { id: 'req-123' } as never
    const result = controller.health(fakeReq)
    expect(result.status).toBe('ok')
    expect(result.requestId).toBe('req-123')
    expect(result.service).toBe('gateway')
  })
})
