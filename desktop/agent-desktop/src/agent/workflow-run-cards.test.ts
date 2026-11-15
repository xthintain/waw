import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TuiWorkflowRun } from './tui-types'

vi.mock('./tui-host-api', () => ({ tuiFetchWorkflowRuns: vi.fn() }))

import { tuiFetchWorkflowRuns } from './tui-host-api'
import {
  clearWorkflowRunCards,
  getWorkflowRunCardsVersion,
  refreshWorkflowRuns,
  requestWorkflowRunsRefresh,
  resetWorkflowRunCards,
  WORKFLOW_RUNS_REFRESH_MS,
  workflowRunById,
} from './workflow-run-cards'

const fetchRuns = vi.mocked(tuiFetchWorkflowRuns)

function run(
  id: string,
  sessionId: string,
  status: TuiWorkflowRun['status'] = 'running',
): TuiWorkflowRun {
  return {
    id,
    sessionId,
    status,
    sandboxMode: 'in-process',
    createdAt: '2026-11-13T00:00:00.000Z',
    progress: { done: 0, total: 2 },
  }
}

beforeEach(() => {
  resetWorkflowRunCards()
  fetchRuns.mockReset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('workflow run mirror', () => {
  it('replaces one conversation and keeps the others', async () => {
    fetchRuns.mockResolvedValueOnce([run('a', 's1'), run('b', 's1')])
    await refreshWorkflowRuns('s1')
    fetchRuns.mockResolvedValueOnce([run('c', 's2')])
    await refreshWorkflowRuns('s2')

    fetchRuns.mockResolvedValueOnce([run('b', 's1', 'completed')])
    await refreshWorkflowRuns('s1')

    expect(workflowRunById('a')).toBeUndefined()
    expect(workflowRunById('b')?.status).toBe('completed')
    expect(workflowRunById('c')?.sessionId).toBe('s2')
  })

  it('keeps the mirror when the host cannot answer', async () => {
    fetchRuns.mockResolvedValueOnce([run('a', 's1')])
    await refreshWorkflowRuns('s1')
    const before = getWorkflowRunCardsVersion()

    fetchRuns.mockResolvedValueOnce(null)
    await refreshWorkflowRuns('s1')

    expect(workflowRunById('a')).toBeDefined()
    expect(getWorkflowRunCardsVersion()).toBe(before)
  })

  it('coalesces a burst of node frames into one fetch', async () => {
    fetchRuns.mockResolvedValue([])
    requestWorkflowRunsRefresh('s1')
    requestWorkflowRunsRefresh('s1')
    requestWorkflowRunsRefresh('s1')
    expect(fetchRuns).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(WORKFLOW_RUNS_REFRESH_MS)
    expect(fetchRuns).toHaveBeenCalledTimes(1)
  })

  it('drops everything when the host restarts', async () => {
    fetchRuns.mockResolvedValueOnce([run('a', 's1')])
    await refreshWorkflowRuns('s1')
    clearWorkflowRunCards()
    expect(workflowRunById('a')).toBeUndefined()
  })
})
