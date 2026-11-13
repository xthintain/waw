import { describe, expect, it } from 'vitest'
import type { TuiWorkflowRun } from '../agent/tui-types'
import {
  currentWorkflowNode,
  isTerminalRun,
  workflowElapsedMs,
  workflowNodeLabel,
  workflowOutputText,
  workflowProgress,
  workflowTone,
} from './workflow-format'

function run(patch: Partial<TuiWorkflowRun> = {}): TuiWorkflowRun {
  return {
    id: 'r1',
    sessionId: 's1',
    status: 'running',
    sandboxMode: 'in-process',
    createdAt: '2026-11-13T00:00:00.000Z',
    ...patch,
  }
}

describe('workflow run presentation', () => {
  it('prefers the host progress and falls back to node states', () => {
    expect(workflowProgress(run({ progress: { done: 1, total: 4 } }))).toEqual({
      done: 1,
      total: 4,
    })
    const nodes = [
      { id: '1', classType: 'input', status: 'completed' as const },
      { id: '2', classType: 'agent', status: 'running' as const },
      { id: '3', classType: 'text', status: 'skipped' as const },
    ]
    expect(workflowProgress(run({ nodes }))).toEqual({ done: 2, total: 3 })
  })

  it('clamps a malformed progress count instead of dividing by it', () => {
    expect(workflowProgress(run({ progress: { done: 9, total: 4 } }))).toEqual({
      done: 4,
      total: 4,
    })
    expect(workflowProgress(run({ progress: { done: -2, total: 4 } }))).toEqual({
      done: 0,
      total: 4,
    })
    // A total of zero falls back to the node list rather than producing NaN%.
    const nodes = [{ id: '1', classType: 'input', status: 'completed' as const }]
    expect(workflowProgress(run({ progress: { done: 1, total: 0 }, nodes }))).toEqual({
      done: 1,
      total: 1,
    })
  })

  it('names the running node by class type, not by bare id', () => {
    const nodes = [
      { id: '1', classType: 'input', status: 'completed' as const },
      { id: '7', classType: 'agent', status: 'running' as const },
    ]
    expect(currentWorkflowNode(run({ nodes }))?.id).toBe('7')
    expect(workflowNodeLabel(nodes[1]!)).toBe('agent · 7')
    // The host names the node explicitly when several could be ready.
    expect(currentWorkflowNode(run({ nodes, currentNodeId: '1' }))?.id).toBe('1')
  })

  it('reads the report output first, then the first string output', () => {
    expect(workflowOutputText(run({ outputs: { report: '# 结论', other: 'x' } }))).toBe('# 结论')
    expect(workflowOutputText(run({ outputs: { a: 1, b: '文本' } }))).toBe('文本')
  })

  it('measures a settled run between its two timestamps', () => {
    const settled = run({
      endedAt: '2026-11-13T00:01:00.000Z',
      status: 'completed',
    })
    expect(workflowElapsedMs(settled, Date.parse('2026-11-13T09:00:00.000Z'))).toBe(60_000)
    expect(isTerminalRun(settled.status)).toBe(true)
    expect(workflowTone(settled.status)).toBe('ok')
    expect(workflowTone('running')).toBe('run')
    expect(workflowTone('cancelled')).toBe('muted')
  })
})
