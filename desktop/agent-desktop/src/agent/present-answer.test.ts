import { describe, expect, it } from 'vitest'
import { buildPresentAnswer } from './present-answer'
import type { TuiPresentRequest } from './tui-types'

const request: TuiPresentRequest = {
  prompt: '选一张',
  mode: 'pick_one',
  layout: 'nine',
  items: [
    { id: 'i1', kind: 'image', title: '第一张' },
    { id: 'i2', kind: 'image', filename: 'second.png' },
  ],
}

describe('buildPresentAnswer', () => {
  it('answers a pick with ids and titles', () => {
    const answer = JSON.parse(
      buildPresentAnswer({ request, selected: ['i1'], action: 'select' }),
    ) as Record<string, unknown>
    expect(answer.action).toBe('select')
    expect(answer.mode).toBe('pick_one')
    expect(answer.layout).toBe('nine')
    expect(answer.selected).toEqual(['i1'])
    expect(answer.titles).toEqual(['第一张'])
    expect('comment' in answer).toBe(false)
  })

  it('turns an empty pick with a comment into a reject', () => {
    const answer = JSON.parse(
      buildPresentAnswer({ request, selected: [], comment: '都不合适', action: 'select' }),
    ) as Record<string, unknown>
    expect(answer.action).toBe('reject')
    expect(answer.comment).toBe('都不合适')
  })

  it('skip never carries a selection', () => {
    const answer = JSON.parse(
      buildPresentAnswer({ request, selected: ['i1'], action: 'skip' }),
    ) as Record<string, unknown>
    expect(answer.action).toBe('skip')
    expect(answer.selected).toEqual([])
    expect(answer.titles).toEqual([])
  })

  it('confirm acknowledges with the ids the gallery posted', () => {
    const answer = JSON.parse(
      buildPresentAnswer({
        request: { ...request, mode: 'confirm' },
        selected: ['i1', 'i2'],
        action: 'ack',
      }),
    ) as Record<string, unknown>
    expect(answer.action).toBe('ack')
    expect(answer.mode).toBe('confirm')
    expect(answer.titles).toEqual(['第一张', 'second.png'])
  })

  it('falls back to generated ids for unnamed cards', () => {
    const answer = JSON.parse(
      buildPresentAnswer({
        request: { items: [{ kind: 'image' }] },
        selected: ['i1'],
        action: 'select',
      }),
    ) as Record<string, unknown>
    expect(answer.selected).toEqual(['i1'])
  })
})
