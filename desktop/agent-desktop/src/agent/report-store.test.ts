import { afterEach, describe, expect, it } from 'vitest'
import {
  applyReportUpdate,
  defaultExpandedIds,
  getReportsVersion,
  parseReport,
  resetReports,
  sessionReports,
  syncReportsFromServer,
} from './report-store'
import type { TuiReport } from './tui-types'

function block(over: Partial<TuiReport> = {}): TuiReport {
  return {
    id: 'r1',
    sessionId: 's1',
    title: 'Build',
    status: 'running',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...over,
  }
}

afterEach(() => resetReports())

describe('report store', () => {
  it('rejects a frame that is not a complete block', () => {
    expect(parseReport(null)).toBeNull()
    expect(parseReport({ id: 'x', sessionId: 's1' })).toBeNull()
    expect(parseReport({ ...block(), status: 'thinking' })).toBeNull()
  })

  it('upserts by id and bumps the version', () => {
    applyReportUpdate(block())
    const before = getReportsVersion()
    applyReportUpdate(block({ status: 'done', updatedAt: 2_000 }))
    expect(getReportsVersion()).toBeGreaterThan(before)
    expect(sessionReports('s1')).toEqual([expect.objectContaining({ id: 'r1', status: 'done' })])
  })

  it('drops an older frame instead of reopening a settled block', () => {
    applyReportUpdate(block({ status: 'done', updatedAt: 2_000 }))
    applyReportUpdate(block({ status: 'running', updatedAt: 1_500 }))
    expect(sessionReports('s1')[0]?.status).toBe('done')
  })

  it('keeps conversations apart and sorts running work first', () => {
    applyReportUpdate(block({ id: 'old', sessionId: 's1', status: 'done', updatedAt: 3_000 }))
    applyReportUpdate(block({ id: 'live', sessionId: 's1', status: 'running', updatedAt: 1_000 }))
    applyReportUpdate(block({ id: 'other', sessionId: 's2', updatedAt: 9_000 }))
    expect(sessionReports('s1').map((row) => row.id)).toEqual(['live', 'old'])
    expect(sessionReports('s2').map((row) => row.id)).toEqual(['other'])
    expect(sessionReports(undefined)).toEqual([])
  })

  it('opens every block up to three, then only the newest', () => {
    const three = [block({ id: 'a' }), block({ id: 'b' }), block({ id: 'c' })]
    expect(defaultExpandedIds(three)).toEqual(['a', 'b', 'c'])
    const four = [...three, block({ id: 'd' })]
    expect(defaultExpandedIds(four)).toEqual(['a'])
    expect(defaultExpandedIds([])).toEqual([])
  })

  it('replaces a session from the recovery route without touching others', () => {
    applyReportUpdate(block({ id: 'keep', sessionId: 's2' }))
    syncReportsFromServer('s1', [block({ id: 'fetched' })])
    expect(sessionReports('s1').map((row) => row.id)).toEqual(['fetched'])
    expect(sessionReports('s2').map((row) => row.id)).toEqual(['keep'])
  })
})
