import { describe, expect, it } from 'vitest'
import { guidanceCoverage, orderGuidance, type ToolGuidanceRow } from './tool-guidance'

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
