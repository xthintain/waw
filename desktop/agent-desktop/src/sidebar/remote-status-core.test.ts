/**
 * The dot's rules, separated from React and fetch.
 *
 * The cases that matter in the sidebar: a trailing slash must not create a
 * second entry, a collapsed row never advertises liveness, and a frame from the
 * host is validated before it can paint anything.
 */
import { describe, expect, it } from 'vitest'
import {
  canonicalRemoteLocation,
  parseRemoteAgentEvent,
  remoteDotState,
  remoteMarkTitle,
  shouldReplaceHealth,
} from './remote-status-core'

describe('canonicalRemoteLocation', () => {
  it('normalizes the spellings a project can carry', () => {
    expect(canonicalRemoteLocation('ssh://oem/data1/ws')).toBe('ssh://oem/data1/ws')
    expect(canonicalRemoteLocation('  ssh://oem/data1/ws/  ')).toBe('ssh://oem/data1/ws')
    expect(canonicalRemoteLocation('ssh://oem')).toBe('ssh://oem/')
    expect(canonicalRemoteLocation('ssh://oem/')).toBe('ssh://oem/')
  })

  it('refuses anything that is not an ssh workspace', () => {
    expect(canonicalRemoteLocation('')).toBeNull()
    expect(canonicalRemoteLocation('/home/xthintain')).toBeNull()
    expect(canonicalRemoteLocation('agentWs://pod@127.0.0.1/x')).toBeNull()
    expect(canonicalRemoteLocation('ssh://bad host/w')).toBeNull()
  })
})

describe('remoteDotState', () => {
  const ok = { state: 'ok' as const, at: 1 }
  const bad = { state: 'error' as const, error: 'refused', at: 2 }

  it('is off whenever the row is collapsed', () => {
    expect(remoteDotState(ok, false, false)).toBe('off')
    expect(remoteDotState(bad, true, false)).toBe('off')
  })

  it('shows a known value over a confirmatory probe', () => {
    expect(remoteDotState(ok, true, true)).toBe('ok')
    expect(remoteDotState(bad, false, true)).toBe('error')
  })

  it('is grey while the first probe runs and before one starts', () => {
    expect(remoteDotState(undefined, true, true)).toBe('probing')
    expect(remoteDotState(undefined, false, true)).toBe('off')
  })
})

describe('shouldReplaceHealth', () => {
  it('keeps the freshest observation, last writer winning ties', () => {
    expect(shouldReplaceHealth(undefined, { state: 'ok', at: 1 })).toBe(true)
    expect(shouldReplaceHealth({ state: 'ok', at: 5 }, { state: 'error', at: 4 })).toBe(false)
    expect(shouldReplaceHealth({ state: 'ok', at: 5 }, { state: 'error', at: 5 })).toBe(true)
  })
})

describe('parseRemoteAgentEvent', () => {
  it('accepts the frame the host sends', () => {
    expect(
      parseRemoteAgentEvent({
        type: 'remote_agent',
        location: 'ssh://oem/w',
        state: 'error',
        error: 'ssh: connect failed',
        at: 12,
      }),
    ).toEqual({
      location: 'ssh://oem/w',
      health: { state: 'error', error: 'ssh: connect failed', at: 12 },
    })
  })

  it('drops malformed frames instead of painting a dot from them', () => {
    expect(parseRemoteAgentEvent(null)).toBeNull()
    expect(parseRemoteAgentEvent({ type: 'block' })).toBeNull()
    expect(
      parseRemoteAgentEvent({ type: 'remote_agent', location: '/local', state: 'ok', at: 1 }),
    ).toBeNull()
    expect(
      parseRemoteAgentEvent({
        type: 'remote_agent',
        location: 'ssh://oem/w',
        state: 'warn',
        at: 1,
      }),
    ).toBeNull()
    expect(
      parseRemoteAgentEvent({
        type: 'remote_agent',
        location: 'ssh://oem/w',
        state: 'ok',
        at: 'x',
      }),
    ).toBeNull()
  })
})

describe('remoteMarkTitle', () => {
  it('explains the state, including the reason for red', () => {
    expect(remoteMarkTitle('off')).toContain('未打开')
    expect(remoteMarkTitle('probing')).toContain('正在连接')
    expect(remoteMarkTitle('ok')).toContain('已连接')
    expect(remoteMarkTitle('error', { state: 'error', error: 'refused', at: 1 })).toContain(
      'refused',
    )
  })
})
