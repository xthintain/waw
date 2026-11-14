import { describe, expect, it } from 'vitest'
import {
  canPolish,
  draftDirty,
  guidanceCoverage,
  guidanceOverrideCount,
  isEditingVisible,
  orderGuidance,
  type ToolGuidanceRow,
} from './tool-guidance'

function row(name: string, usage: string, category = 'fs'): ToolGuidanceRow {
  return { name, category, summary: `${name} summary`, usage }
}

describe('tool guidance coverage', () => {
  it('counts the tools that have a usage note', () => {
    const rows = [row('a::one', '用它'), row('a::two', '   '), row('a::three', '')]
    expect(guidanceCoverage(rows)).toMatchObject({
      total: 3,
      withGuidance: 1,
      missing: [{ name: 'a::two' }, { name: 'a::three' }],
    })
  })

  it('puts the gaps first, then sorts by name', () => {
    const rows = [
      row('b::has', '用它'),
      row('a::has', '用它'),
      row('c::gap', ''),
      row('a::gap', ' '),
    ]
    expect(orderGuidance(rows).map((item) => item.name)).toEqual([
      'a::gap',
      'c::gap',
      'a::has',
      'b::has',
    ])
  })

  it('does not mutate the input', () => {
    const rows = [row('b::x', '用它'), row('a::y', '')]
    orderGuidance(rows)
    expect(rows.map((item) => item.name)).toEqual(['b::x', 'a::y'])
  })
})

describe('editing a guidance note', () => {
  it('treats whitespace-only differences as no change', () => {
    expect(draftDirty('  先读再改 ', '先读再改')).toBe(false)
    expect(draftDirty('先读再改。', '先读再改')).toBe(true)
    expect(draftDirty('', '先读再改')).toBe(true)
    expect(draftDirty('  ', '')).toBe(false)
  })

  it('only offers polish once there is a draft', () => {
    expect(canPolish('先读再改')).toBe(true)
    expect(canPolish('   ')).toBe(false)
    expect(canPolish('')).toBe(false)
  })

  it('notices when a filter hid the row being edited', () => {
    const rows = [row('fs::read_file', '用它')]
    expect(isEditingVisible('fs::read_file', rows)).toBe(true)
    expect(isEditingVisible('fs::write_file', rows)).toBe(false)
    expect(isEditingVisible(null, [])).toBe(true)
  })

  it('counts the user-customized rows only', () => {
    const rows: ToolGuidanceRow[] = [
      { ...row('a::one', '自定义'), overridden: true, usageDefault: '默认' },
      { ...row('a::two', '用它') },
      { ...row('a::three', '') },
    ]
    expect(guidanceOverrideCount(rows)).toBe(1)
    expect(guidanceOverrideCount([])).toBe(0)
  })
})
