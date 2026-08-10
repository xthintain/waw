import { describe, expect, it } from 'vitest'
import { HealthController } from '../src/api/health.controller'

describe('HealthController (auth-service)', () => {
  it('returns ok with requestId', () => {
    const controller = new HealthController()
    const fakeReq = { id: 'req-auth-1' } as never
    const result = controller.health(fakeReq)
    expect(result.status).toBe('ok')
    expect(result.service).toBe('auth-service')
    expect(result.requestId).toBe('req-auth-1')
  })
})
