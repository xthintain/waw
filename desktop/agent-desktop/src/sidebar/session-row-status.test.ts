import { describe, expect, it } from 'vitest'
import { sessionRowStatus } from './session-row-status'

describe('sessionRowStatus', () => {
  it('shows Running without mirroring status-bar phase or thinking descriptions', () => {
    expect(
      sessionRowStatus(
        { startedAt: 1000, phase: '思考中' },
        { sessionId: 's1', outcome: 'done', elapsedMs: 500 },
      ),
    ).toEqual({ kind: 'running', label: 'Running', startedAt: 1000 })

    expect(sessionRowStatus({ startedAt: 2000, phase: '工具 · shell::exec' }, null)).toEqual({
      kind: 'running',
      label: 'Running',
      startedAt: 2000,
    })
  })

  it('shows Complete right after a run finishes cleanly', () => {
    expect(sessionRowStatus(null, { sessionId: 's1', outcome: 'done', elapsedMs: 12_030 })).toEqual(
      { kind: 'complete', label: 'Complete', elapsedMs: 12_030 },
    )
  })

  it('falls back to timestamp when idle or when the last run did not complete cleanly', () => {
    expect(sessionRowStatus(null, null)).toBeNull()
    expect(
      sessionRowStatus(null, { sessionId: 's1', outcome: 'error', elapsedMs: 3_000 }),
    ).toBeNull()
    expect(
      sessionRowStatus(null, { sessionId: 's1', outcome: 'interrupted', elapsedMs: null }),
    ).toBeNull()
  })
})
