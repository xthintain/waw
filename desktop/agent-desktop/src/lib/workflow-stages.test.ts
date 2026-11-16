import { describe, expect, it } from 'vitest'
import type { TuiWorkflowNodeProgress } from '../agent/tui-types'
import { STAGE_DONE_LIMIT, stageDurationMs, stageView } from './workflow-stages'

function node(
  id: string,
  status: TuiWorkflowNodeProgress['status'],
  extra: Partial<TuiWorkflowNodeProgress> = {},
): TuiWorkflowNodeProgress {
  return { id, classType: `Type${id}`, status, ...extra }
}

const ids = (nodes: TuiWorkflowNodeProgress[]): string[] => nodes.map((n) => n.id)

describe('stageView', () => {
  it('keeps the recent trail, the running node and the next pending one', () => {
    const nodes = [
      ...Array.from({ length: 10 }, (_, i) => node(`d${i}`, 'completed')),
      node('run', 'running'),
      ...Array.from({ length: 7 }, (_, i) => node(`p${i}`, 'pending')),
    ]
    const view = stageView(nodes)
    expect(ids(view.rows)).toEqual([
      ...Array.from({ length: STAGE_DONE_LIMIT }, (_, i) => `d${10 - STAGE_DONE_LIMIT + i}`),
      'run',
      'p0',
    ])
    expect(view.hiddenDone).toBe(10 - STAGE_DONE_LIMIT)
    expect(view.hiddenPending).toBe(6)
    expect(view.truncated).toBe(true)
  })

  it('shows every node when expanded', () => {
    const nodes = [node('a', 'completed'), node('b', 'running'), node('c', 'pending')]
    const view = stageView(nodes, { expanded: true })
    expect(ids(view.rows)).toEqual(['a', 'b', 'c'])
    expect(view).toMatchObject({ hiddenDone: 0, hiddenPending: 0, truncated: false })
  })

  it('pins a failed node even when it is not the current one, and counts skipped as done', () => {
    const nodes = [
      node('skip', 'skipped'),
      ...Array.from({ length: 8 }, (_, i) => node(`d${i}`, 'completed')),
      node('bad', 'failed'),
    ]
    const view = stageView(nodes)
    expect(ids(view.rows)).toContain('bad')
    expect(ids(view.rows)).not.toContain('skip')
    expect(view.hiddenDone).toBe(8 - STAGE_DONE_LIMIT + 1)
  })

  it('keeps graph order instead of grouping by status', () => {
    const nodes = [node('p0', 'pending'), node('r', 'running'), node('d0', 'completed')]
    expect(ids(stageView(nodes).rows)).toEqual(['p0', 'r', 'd0'])
  })

  it('handles an empty or doneLimit=0 list', () => {
    expect(stageView([]).rows).toEqual([])
    const nodes = [node('a', 'completed'), node('b', 'completed')]
    const view = stageView(nodes, { doneLimit: 0 })
    expect(view.rows).toEqual([])
    expect(view.hiddenDone).toBe(2)
  })
})

describe('stageDurationMs', () => {
  it('reports a finished span and ignores a missing one', () => {
    expect(
      stageDurationMs(
        node('a', 'completed', {
          startedAt: '2026-11-16T04:00:00.000Z',
          endedAt: '2026-11-16T04:00:01.500Z',
        }),
      ),
    ).toBe(1500)
    expect(stageDurationMs(node('a', 'running'))).toBeNull()
  })
})
