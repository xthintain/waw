import { describe, expect, it } from 'vitest'
import { isWorkflowRunTool, runSummaryFromResult, workflowRunIdFromResult } from './WorkflowRunCard'

describe('workflow run card', () => {
  it('claims only the tools that start a run', () => {
    expect(isWorkflowRunTool('workflow::run')).toBe(true)
    expect(isWorkflowRunTool('workflow::explore')).toBe(true)
    expect(isWorkflowRunTool('workflow::fill_run')).toBe(true)
    expect(isWorkflowRunTool('workflow::validate')).toBe(false)
  })

  it('reads the run id from the submitted summary', () => {
    expect(workflowRunIdFromResult('{"id":"run-1","status":"queued"}')).toBe('run-1')
    expect(workflowRunIdFromResult('{"runId":"run-2"}')).toBe('run-2')
  })

  it('keeps the submitted summary as a run record after a host restart', () => {
    const run = runSummaryFromResult(
      JSON.stringify({
        id: 'run-1',
        sessionId: 's1',
        status: 'running',
        createdAt: '2026-11-13T00:00:00.000Z',
        progress: { done: 1, total: 3 },
        nodes: [{ id: '1', classType: 'Tool', status: 'completed' }],
      }),
    )
    expect(run).toMatchObject({
      id: 'run-1',
      status: 'running',
      progress: { done: 1, total: 3 },
      nodes: [{ id: '1', classType: 'Tool', status: 'completed' }],
    })
    // A shape the card cannot trust still names a run; state falls back safely.
    expect(runSummaryFromResult('{"id":"r2","status":"weird"}')?.status).toBe('running')
  })

  it('leaves a plain or unreadable result to the generic row', () => {
    expect(workflowRunIdFromResult('template not found: x')).toBe('')
    expect(workflowRunIdFromResult('{"status":"queued"}')).toBe('')
    expect(workflowRunIdFromResult('{"id":')).toBe('')
    expect(workflowRunIdFromResult('')).toBe('')
  })
})
