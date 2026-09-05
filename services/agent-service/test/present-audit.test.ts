import { describe, expect, it } from 'vitest'
import { parsePresentSelection } from '../src/business/tools/present-audit'

describe('parsePresentSelection', () => {
  it('解析 select 与 selected ids', () => {
    expect(
      parsePresentSelection(JSON.stringify({ action: 'select', selected: ['i1', 'i2'] })),
    ).toEqual({
      action: 'select',
      selected: ['i1', 'i2'],
    })
  })

  it('忽略非字符串 selected', () => {
    expect(parsePresentSelection(JSON.stringify({ action: 'skip', selected: [1, 'ok'] }))).toEqual({
      action: 'skip',
      selected: ['ok'],
    })
  })

  it('非 JSON 返回空对象', () => {
    expect(parsePresentSelection('not-json')).toEqual({})
  })
})
