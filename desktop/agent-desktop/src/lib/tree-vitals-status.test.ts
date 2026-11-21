import { describe, expect, it } from 'vitest'
import {
  deriveBranchBars,
  deriveSyncVitals,
  summarizeNodes,
  type SyncStatusLike,
} from './tree-vitals-status'

const NOW = 1_700_000_000_000

function status(
  overrides: Partial<SyncStatusLike> = {},
  sync: SyncStatusLike['sync'] = {},
): SyncStatusLike {
  return {
    ok: true,
    available: true,
    hasApp: true,
    token: { valid: true },
    sync: { pending: 0, reason: '', project: { bound: true, name: 'web-agent' }, ...sync },
    ...overrides,
  }
}

describe('deriveSyncVitals', () => {
  it('is unknown without a status or when the host failed the read', () => {
    expect(deriveSyncVitals(null, NOW).phase).toBe('unknown')
    expect(deriveSyncVitals({ ok: false, available: true }, NOW).phase).toBe('unknown')
  })

  it('reports a missing bdy-core instead of asking for a login', () => {
    expect(deriveSyncVitals({ ok: true, available: false, hasApp: true }, NOW).phase).toBe(
      'unsupported',
    )
  })

  it('is signed out without an app key or a valid token', () => {
    expect(deriveSyncVitals(status({ hasApp: false }), NOW).phase).toBe('signed-out')
    expect(deriveSyncVitals(status({ token: { valid: false } }), NOW).phase).toBe('signed-out')
  })

  it('accepts either token source as valid', () => {
    expect(
      deriveSyncVitals(status({ token: { valid: false } }, { tokenValid: true }), NOW).phase,
    ).toBe('synced')
  })

  it('separates bound-and-idle from never-bound', () => {
    expect(deriveSyncVitals(status(), NOW).phase).toBe('synced')
    const unbound = deriveSyncVitals(
      status({}, { project: { bound: false, name: 'web-agent' } }),
      NOW,
    )
    expect(unbound.phase).toBe('unbound')
    expect(unbound.bound).toBe(false)
  })

  it('is queued while snapshots wait without a failure', () => {
    const vitals = deriveSyncVitals(status({}, { pending: 3 }), NOW)
    expect(vitals.phase).toBe('queued')
    expect(vitals.pending).toBe(3)
    expect(vitals.label).toContain('3')
  })

  it('is retrying only when a failure is followed by a future retry', () => {
    const vitals = deriveSyncVitals(
      status(
        {},
        {
          pending: 2,
          syncDiagnostic: { message: 'token expired', errorKind: 'auth' },
          syncAttempt: 3,
          syncNextRetryMs: NOW + 12_000,
        },
      ),
      NOW,
    )
    expect(vitals.phase).toBe('retrying')
    expect(vitals.retryInMs).toBe(12_000)
    expect(vitals.attempt).toBe(3)
    expect(vitals.diagnostic).toBe('token expired')
    expect(vitals.label).toContain('12 秒后重试')
  })

  it('falls back to queued when a failed retry is already due', () => {
    const vitals = deriveSyncVitals(
      status({}, { pending: 1, syncDiagnostic: { message: 'boom' }, syncNextRetryMs: NOW - 1 }),
      NOW,
    )
    expect(vitals.phase).toBe('queued')
    expect(vitals.retryInMs).toBe(0)
  })

  it('treats an expired queue as failed, not as retrying', () => {
    const vitals = deriveSyncVitals(
      status({}, { pending: 4, exception: true, syncDiagnostic: { message: 'wait expired' } }),
      NOW,
    )
    expect(vitals.phase).toBe('failed')
    expect(vitals.pending).toBe(4)
  })

  it('summarizes a structured diagnostic when it has no message', () => {
    const vitals = deriveSyncVitals(
      status(
        {},
        {
          pending: 1,
          syncDiagnostic: { errorKind: 'http', httpStatus: 403, stage: 'blocks' },
          syncNextRetryMs: NOW + 1,
        },
      ),
      NOW,
    )
    expect(vitals.diagnostic).toBe('http · 403 · blocks')
  })

  it('shortens the pending commit id', () => {
    const vitals = deriveSyncVitals(status({}, { syncCommitId: 'abcdef0123456789' }), NOW)
    expect(vitals.commitShort).toBe('abcdef01')
  })
})

describe('deriveBranchBars', () => {
  const nodes = [
    { id: 'a', branch: 'main' },
    { id: 'b', branch: 'feature/x' },
    { id: 'c', branch: 'main' },
    { id: 'd', branch: 'feature/x' },
    { id: 'e', branch: 'main' },
  ]

  it('groups by branch, HEAD first, then first appearance', () => {
    const { bars, overflow } = deriveBranchBars(nodes, 'b')
    expect(bars).toEqual([
      { branch: 'feature/x', count: 2, head: true },
      { branch: 'main', count: 3, head: false },
    ])
    expect(overflow).toBe(0)
  })

  it('keeps the head bar first even when its branch appeared later', () => {
    const bars = deriveBranchBars(
      [
        { id: 'a', branch: 'feature/x' },
        { id: 'b', branch: 'main' },
      ],
      'b',
    ).bars
    expect(bars[0]).toEqual({ branch: 'main', count: 1, head: true })
    expect(bars[1]).toEqual({ branch: 'feature/x', count: 1, head: false })
  })

  it('counts branches it cannot draw', () => {
    const many = Array.from({ length: 11 }, (_, index) => ({
      id: `n${index}`,
      branch: `b${index}`,
    }))
    const { bars, overflow } = deriveBranchBars(many, 'n0', 8)
    expect(bars).toHaveLength(8)
    expect(overflow).toBe(3)
  })

  it('returns nothing for an empty timeline', () => {
    expect(deriveBranchBars([], '')).toEqual({ bars: [], overflow: 0 })
  })
})

describe('summarizeNodes', () => {
  it('counts branches, forks and restorable nodes', () => {
    expect(
      summarizeNodes([
        { branch: 'main', restorable: true },
        { branch: 'main', forkedFrom: { id: 'x', branch: 'main' }, restorable: true },
        { branch: 'feature', restorable: false },
      ]),
    ).toEqual({ total: 3, branches: 2, forks: 1, restorable: 2 })
  })
})
