import { afterEach, describe, expect, it } from 'vitest'
import {
  applyTaskUpdate,
  getTasksVersion,
  hasFreshSettlements,
  markTasksLostOnRestart,
  markTasksSeen,
  parseTaskSummary,
  resetTaskStore,
  runningTasks,
  sessionTasks,
  subscribeTasks,
  taskById,
} from './task-store'
import type { TuiTaskSummary } from './tui-types'

function row(over: Partial<TuiTaskSummary> = {}): TuiTaskSummary {
  return {
    id: 'task-1',
    kind: 'shell',
    sessionId: 's1',
    command: 'pnpm build',
    cwd: '/repo',
    status: 'running',
    startedAt: '2026-11-05T10:00:00.000Z',
    exitCode: null,
    timedOut: false,
    notify: true,
    wake: 'none',
    delivered: false,
    bytesOut: 0,
    bytesErr: 0,
    logTruncated: false,
    ...over,
  }
}

afterEach(() => resetTaskStore())

describe('task-store', () => {
  it('merges a row and tells subscribers', () => {
    let hits = 0
    subscribeTasks(() => {
      hits += 1
    })
    const before = getTasksVersion()
    applyTaskUpdate(row())
    expect(taskById('task-1')?.status).toBe('running')
    expect(hits).toBe(1)
    expect(getTasksVersion()).toBeGreaterThan(before)
  })

  it('does not redraw on an identical frame', () => {
    applyTaskUpdate(row())
    let hits = 0
    subscribeTasks(() => {
      hits += 1
    })
    applyTaskUpdate(row())
    expect(hits).toBe(0)
  })

  it('never resurrects a settled task from a late running frame', () => {
    applyTaskUpdate(
      row({
        status: 'done',
        exitCode: 0,
        endedAt: '2026-11-05T10:02:00.000Z',
        durationMs: 120_000,
      }),
    )
    applyTaskUpdate(row({ status: 'running' }))
    expect(taskById('task-1')?.status).toBe('done')
    expect(taskById('task-1')?.exitCode).toBe(0)
  })

  it('keeps the newer of two settled frames', () => {
    applyTaskUpdate(row({ status: 'done', endedAt: '2026-11-05T10:02:00.000Z' }))
    applyTaskUpdate(row({ status: 'killed', endedAt: '2026-11-05T10:01:00.000Z' }))
    expect(taskById('task-1')?.status).toBe('done')
    applyTaskUpdate(row({ status: 'killed', endedAt: '2026-11-05T10:03:00.000Z' }))
    expect(taskById('task-1')?.status).toBe('killed')
  })

  it('lists a conversation newest first and counts only its running rows', () => {
    applyTaskUpdate(row({ id: 'a', startedAt: '2026-11-05T10:00:00.000Z' }))
    applyTaskUpdate(row({ id: 'b', startedAt: '2026-11-05T10:05:00.000Z' }))
    applyTaskUpdate(row({ id: 'c', sessionId: 's2', startedAt: '2026-11-05T10:06:00.000Z' }))
    applyTaskUpdate(
      row({
        id: 'd',
        status: 'done',
        startedAt: '2026-11-05T10:02:00.000Z',
        endedAt: '2026-11-05T10:07:00.000Z',
      }),
    )
    expect(sessionTasks('s1').map((t) => t.id)).toEqual(['b', 'd', 'a'])
    expect(runningTasks('s1').map((t) => t.id)).toEqual(['b', 'a'])
    expect(runningTasks().map((t) => t.id)).toContain('c')
  })

  it('treats a settlement as fresh until the user looks', () => {
    applyTaskUpdate(row({ status: 'done', endedAt: new Date().toISOString() }))
    expect(hasFreshSettlements('s1')).toBe(true)
    markTasksSeen('s1')
    expect(hasFreshSettlements('s1')).toBe(false)
    // A later settlement is fresh again.
    applyTaskUpdate(
      row({
        id: 'later',
        status: 'failed',
        endedAt: new Date(Date.now() + 1_000).toISOString(),
      }),
    )
    expect(hasFreshSettlements('s1')).toBe(true)
  })

  it('drops malformed rows instead of painting an empty card', () => {
    expect(parseTaskSummary(null)).toBeNull()
    expect(parseTaskSummary({ command: 'x', status: 'running' })).toBeNull()
    expect(parseTaskSummary({ id: 'x', command: 'x', status: 'weird' })).toBeNull()
    applyTaskUpdate({ id: 'x', command: 'x', status: 'weird' })
    expect(taskById('x')).toBeUndefined()
  })

  it('marks cached running tasks lost on host restart without touching settled rows', () => {
    applyTaskUpdate(row({ id: 'live', status: 'running', endedAt: undefined }))
    applyTaskUpdate(row({ id: 'finished', status: 'done', endedAt: '2026-04-12T12:01:00.000Z' }))
    markTasksLostOnRestart()
    expect(taskById('live')?.status).toBe('lost')
    expect(taskById('live')?.endedAt).toBeTruthy()
    expect(taskById('finished')?.status).toBe('done')
  })
})
