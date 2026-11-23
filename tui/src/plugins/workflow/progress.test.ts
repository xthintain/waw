import { describe, expect, it } from 'vitest'
import { countSubProgress, settleRows, type SettleableRow } from './progress.js'

const AT = '2026-01-01T00:00:00.000Z'

function row(status: SettleableRow['status'], patch: Partial<SettleableRow> = {}): SettleableRow {
  return { status, ...patch }
}

describe('settleRows', () => {
  it('closes running and pending rows and leaves terminal ones alone', () => {
    const rows: SettleableRow[] = [
      row('running'),
      row('pending'),
      row('completed', { endedAt: 'earlier' }),
      row('failed', { error: 'real failure' }),
    ]
    expect(settleRows(rows, AT, '运行已取消')).toBe(true)

    expect(rows[0]).toMatchObject({ status: 'skipped', endedAt: AT, error: '运行已取消' })
    expect(rows[1]).toMatchObject({ status: 'skipped', endedAt: AT })
    expect(rows[1]?.error).toBeUndefined()
    expect(rows[2]).toMatchObject({ status: 'completed', endedAt: 'earlier' })
    expect(rows[3]).toMatchObject({ status: 'failed', error: 'real failure' })
  })

  it('is idempotent and reports whether anything changed', () => {
    const rows = [row('running')]
    expect(settleRows(rows, AT, '运行已取消')).toBe(true)
    expect(settleRows(rows, AT, '运行已取消')).toBe(false)
    expect(settleRows([row('completed')], AT, 'x')).toBe(false)
  })

  it('keeps a row own error instead of overwriting it', () => {
    const rows = [row('running', { error: '具体原因' })]
    settleRows(rows, AT, '运行已取消')
    expect(rows[0]?.error).toBe('具体原因')
  })
})

describe('countSubProgress', () => {
  it('counts units only, so integration never changes the denominator', () => {
    expect(
      countSubProgress([
        { id: 'a', parentId: '5', role: 'unit', status: 'completed' },
        { id: 'b', parentId: '5', role: 'unit', status: 'skipped' },
        { id: '__integration', parentId: '5', role: 'integration', status: 'running' },
      ]),
    ).toEqual({ done: 2, total: 2 })
  })

  it('falls back to every row when no unit is tagged', () => {
    expect(
      countSubProgress([
        { id: 'a', parentId: '5', status: 'running' },
        { id: 'b', parentId: '5', status: 'failed' },
      ]),
    ).toEqual({ done: 1, total: 2 })
  })
})
