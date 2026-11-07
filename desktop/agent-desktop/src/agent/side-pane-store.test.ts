import { describe, expect, it } from 'vitest'
import { buildSidePaneItems, countUnread, isLiveItem } from './side-pane-store'
import type { TuiReport, TuiSchedulerJob, TuiWorkflowRun } from './tui-types'

function report(id: string, createdAt: number, status: TuiReport['status'] = 'running'): TuiReport {
  return {
    id,
    sessionId: 's1',
    title: `汇报 ${id}`,
    status,
    createdAt,
    updatedAt: createdAt,
  }
}

function run(
  id: string,
  createdAt: number | string,
  status: TuiWorkflowRun['status'] = 'running',
): TuiWorkflowRun {
  return {
    id,
    sessionId: 's1',
    templateId: 'explore',
    label: `任务 ${id}`,
    status,
    sandboxMode: 'in-process',
    createdAt: typeof createdAt === 'number' ? new Date(createdAt).toISOString() : createdAt,
  }
}

function job(
  id: string,
  createdAt: number,
  status: TuiSchedulerJob['status'] = 'scheduled',
): TuiSchedulerJob {
  return { id, task: `任务 ${id}`, runAt: createdAt + 60_000, sessionId: 's1', status, createdAt }
}

describe('buildSidePaneItems', () => {
  it('mixes the three kinds newest first', () => {
    const items = buildSidePaneItems({
      reports: [report('r1', 3_000)],
      runs: [run('w1', 2_000)],
      jobs: [job('j1', 1_000)],
    })
    expect(items.map((item) => item.id)).toEqual(['report:r1', 'task:w1', 'schedule:j1'])
  })

  it('orders by creation time, not by arrival', () => {
    const items = buildSidePaneItems({
      reports: [report('late', 5_000), report('early', 1_000)],
      runs: [run('mid', 3_000)],
      jobs: [],
    })
    expect(items.map((item) => item.id)).toEqual(['report:late', 'task:mid', 'report:early'])
  })

  it('names a run by its template and falls back to the id', () => {
    const templates = new Map([['explore', '探索']])
    const items = buildSidePaneItems({
      reports: [],
      runs: [run('w1', 1_000), { ...run('w2', 1_000), templateId: 'adhoc' }],
      jobs: [],
      templates,
    })
    const tasks = items.filter((item) => item.kind === 'task')
    expect(tasks.map((item) => (item.kind === 'task' ? item.name : ''))).toEqual(['探索', 'adhoc'])
  })

  it('keeps every waiting job but only the newest settled ones', () => {
    const settled = Array.from({ length: 8 }, (_, index) => job(`old${index}`, index, 'fired'))
    const items = buildSidePaneItems({
      reports: [],
      runs: [],
      jobs: [...settled, job('waiting', -1)],
    })
    const schedules = items.filter((item) => item.kind === 'schedule')
    expect(schedules).toHaveLength(6)
    expect(schedules.some((item) => item.kind === 'schedule' && item.job.id === 'waiting')).toBe(
      true,
    )
  })

  it('treats an unparseable run date as oldest instead of dropping it', () => {
    const items = buildSidePaneItems({
      reports: [report('r1', 10)],
      runs: [run('bad', 'not-a-date')],
      jobs: [],
    })
    expect(items.map((item) => item.id)).toEqual(['report:r1', 'task:bad'])
  })
})

describe('countUnread', () => {
  it('counts items created after the last look', () => {
    const items = buildSidePaneItems({
      reports: [report('r1', 1_000), report('r2', 3_000)],
      runs: [],
      jobs: [],
    })
    expect(countUnread(items, 2_000)).toBe(1)
    expect(countUnread(items, 4_000)).toBe(0)
  })

  it('is zero before the session was ever seen', () => {
    expect(countUnread([], undefined)).toBe(0)
  })
})

describe('isLiveItem', () => {
  it('follows the run and job statuses', () => {
    const [task, settledTask] = buildSidePaneItems({
      reports: [],
      runs: [run('w1', 1_000), run('w2', 1_000, 'completed')],
      jobs: [job('j1', 0), job('j2', 0, 'fired')],
    })
    expect(task && isLiveItem(task)).toBe(true)
    expect(settledTask && isLiveItem(settledTask)).toBe(false)
  })
})
