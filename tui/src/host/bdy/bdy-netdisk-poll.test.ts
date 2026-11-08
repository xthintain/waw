import { describe, expect, it } from 'vitest'
import { classifyNetdiskPollError } from './bdy-netdisk-poll.js'

describe('classifyNetdiskPollError', () => {
  it('reads the device-flow waiting codes', () => {
    expect(classifyNetdiskPollError('oauth error authorization_pending: waiting for user')).toBe(
      'pending',
    )
    expect(classifyNetdiskPollError('oauth error slow_down: poll too fast')).toBe('slow_down')
  })

  it('reads terminal codes', () => {
    expect(classifyNetdiskPollError('oauth error expired_token: code expired')).toBe('expired')
    expect(classifyNetdiskPollError('oauth error access_denied: user refused')).toBe('denied')
  })

  it('leaves real failures for the caller to surface', () => {
    expect(classifyNetdiskPollError('oauth http status 502')).toBe('other')
    expect(classifyNetdiskPollError('missing app credentials')).toBe('other')
  })
})
