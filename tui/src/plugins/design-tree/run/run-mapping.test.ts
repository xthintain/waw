import { describe, expect, it } from 'vitest'
import type { DesignExecution } from '@waw/shared-types'
import type { DesignRunSummary, DesignRunSubProgress } from './ports.js'
import { applyRunToExecution } from './run-mapping.js'

const STARTED = '2026-01-01T00:00:00.000Z'

const base: DesignExecution = {
  id: 'exec-1',
  status: 'running',
  phase: 'implementing',
  startedAt: STARTED,
  maxConcurrent: 3,
  entries: [
    { nodeId: 'c1', state: 'waiting', dependsOn: [], attempts: 0 },
    { nodeId: 'c2', state: 'waiting', dependsOn: ['c1'], attempts: 0 },
  ],
}

const unit = (
  id: string,
  status: DesignRunSubProgress['status'],
  patch: Partial<DesignRunSubProgress> = {},
): DesignRunSubProgress => ({
  id,
  role: 'unit',
  status,
  ...patch,
})

function summary(patch: Partial<DesignRunSummary>): DesignRunSummary {
  return {
    id: 'run-1',
    status: 'running',
    createdAt: STARTED,
    ...patch,
  }
}

describe('applyRunToExecution', () => {
  it('maps live unit rows and keeps the run phase', () => {
    const mapped = applyRunToExecution(
      base,
      summary({
        status: 'running',
        subProgress: [
          unit('c1', 'running', { attempts: 1, startedAt: STARTED }),
          unit('c2', 'pending'),
          { id: '__integration', role: 'integration', status: 'pending' },
        ],
      }),
    )
    expect(mapped.workflowRunId).toBe('run-1')
    expect(mapped.status).toBe('running')
    expect(mapped.phase).toBe('implementing')
    expect(mapped.entries[0]).toMatchObject({ state: 'running', attempts: 1, startedAt: STARTED })
    expect(mapped.entries[1]?.state).toBe('waiting')
  })

  it('moves to integrating/testing while the final step runs', () => {
    const integrating = applyRunToExecution(
      base,
      summary({
        subProgress: [
          unit('c1', 'completed'),
          unit('c2', 'completed'),
          { id: '__integration', role: 'integration', status: 'running' },
        ],
      }),
    )
    expect(integrating.phase).toBe('integrating')

    const testing = applyRunToExecution(
      base,
      summary({
        subProgress: [
          unit('c1', 'completed'),
          unit('c2', 'completed'),
          { id: '__integration', role: 'integration', status: 'completed' },
        ],
      }),
    )
    expect(testing.phase).toBe('testing')
  })

  it('maps a completed run to passed with the integration verdict as the test result', () => {
    const mapped = applyRunToExecution(
      base,
      summary({
        status: 'completed',
        endedAt: '2026-01-01T00:10:00.000Z',
        outputs: {
          result: {
            ok: true,
            units: [
              {
                id: 'c1',
                status: 'implemented',
                attempts: 1,
                verdict: { ok: true, summary: '做了表单校验', files: ['src/a.ts'] },
              },
              { id: 'c2', status: 'implemented', attempts: 2, verdict: { ok: true } },
            ],
            integration: {
              status: 'completed',
              verdict: { ok: true, command: 'pnpm test', summary: 'wired', rounds: 2 },
            },
          },
        },
        subProgress: [{ id: '__integration', role: 'integration', status: 'completed' }],
      }),
    )
    expect(mapped.status).toBe('passed')
    expect(mapped.phase).toBeUndefined()
    expect(mapped.endedAt).toBe('2026-01-01T00:10:00.000Z')
    expect(mapped.entries[0]).toMatchObject({
      state: 'implemented',
      attempts: 1,
      note: '做了表单校验',
    })
    expect(mapped.entries[1]).toMatchObject({ state: 'implemented', attempts: 2 })
    expect(mapped.test).toEqual({
      status: 'passed',
      command: 'pnpm test',
      summary: 'wired',
      rounds: 2,
    })
  })

  it('maps a failed run to failed and keeps the failing unit as the reason', () => {
    const mapped = applyRunToExecution(
      base,
      summary({
        status: 'failed',
        outputs: {
          result: {
            ok: false,
            units: [
              { id: 'c1', status: 'failed', attempts: 2, error: 'cannot implement' },
              { id: 'c2', status: 'blocked', attempts: 0, error: 'dep not done' },
            ],
            integration: { status: 'skipped', error: '有单元未实现，跳过集成' },
          },
        },
      }),
    )
    expect(mapped.status).toBe('failed')
    expect(mapped.error).toBe('cannot implement')
    expect(mapped.entries[0]).toMatchObject({
      state: 'failed',
      attempts: 2,
      note: 'cannot implement',
    })
    expect(mapped.entries[1]).toMatchObject({ state: 'blocked', note: 'dep not done' })
    expect(mapped.test).toBeUndefined()
  })

  it('keeps a cancelled run cancelled', () => {
    const mapped = applyRunToExecution(
      base,
      summary({
        status: 'cancelled',
        subProgress: [unit('c1', 'running', { attempts: 1 })],
      }),
    )
    expect(mapped.status).toBe('cancelled')
    expect(mapped.phase).toBeUndefined()
    // A cancelled run never leaves an entry live: the node goes back to pending,
    // ready for `run` again.
    expect(mapped.entries[0]).toMatchObject({ state: 'waiting', attempts: 1 })
  })

  it('returns rows a cancel settled to skipped to waiting, not blocked', () => {
    const mapped = applyRunToExecution(
      base,
      summary({
        status: 'cancelled',
        endedAt: STARTED,
        subProgress: [
          unit('c1', 'skipped', {
            attempts: 1,
            startedAt: STARTED,
            endedAt: STARTED,
            error: '运行已取消',
          }),
          unit('c2', 'skipped', { endedAt: STARTED }),
        ],
      }),
    )
    expect(mapped.status).toBe('cancelled')
    expect(mapped.entries.map((entry) => entry.state)).toEqual(['waiting', 'waiting'])
    // The stop reason stays on the entry as history, but `statusForEntry` only
    // writes notes for awaiting/blocked nodes, so the tree rows stay note-free.
    expect(mapped.entries[0]?.note).toBe('运行已取消')
  })
})
