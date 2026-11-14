import { describe, expect, it } from 'vitest'
import {
  formatPresentToolResult,
  parsePresentSelection,
} from '../src/business/tools/builtin/present-audit'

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

  it('解析 comment 与 titles', () => {
    expect(
      parsePresentSelection(
        JSON.stringify({
          action: 'reject',
          selected: [],
          titles: [],
          comment: '  都不合适，要侧面图  ',
        }),
      ),
    ).toEqual({
      action: 'reject',
      selected: [],
      titles: [],
      comment: '都不合适，要侧面图',
    })
  })

  it('非 JSON 返回空对象', () => {
    expect(parsePresentSelection('not-json')).toEqual({})
  })

  it('回喂模型时保留 comment，不丢掉用户反馈', () => {
    const raw = formatPresentToolResult(
      JSON.stringify({
        action: 'select',
        selected: ['i1'],
        titles: ['截图'],
        comment: '这张不对，要没有水印的',
      }),
      [{ id: 'i1', kind: 'image', title: '截图', filename: 'a.png' }],
    )
    expect(JSON.parse(raw)).toMatchObject({
      action: 'select',
      selected: ['i1'],
      titles: ['截图'],
      comment: '这张不对，要没有水印的',
      items: [{ id: 'i1', kind: 'image', title: '截图', filename: 'a.png' }],
    })
  })
})
