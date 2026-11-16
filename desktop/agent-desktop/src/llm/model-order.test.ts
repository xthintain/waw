import { describe, expect, it } from 'vitest'
import { enabledFirst } from './model-order'
import type { DesktopModel } from './types'

function model(modelId: string, enabled: boolean): DesktopModel {
  return { id: `id-${modelId}`, providerId: 'p', modelId, enabled } as DesktopModel
}

const ids = (models: DesktopModel[]): string[] => models.map((m) => m.modelId)

describe('enabledFirst', () => {
  it('lifts enabled models above the grey ones', () => {
    const list = [model('a', false), model('b', true), model('c', false), model('d', true)]
    expect(ids(enabledFirst(list))).toEqual(['b', 'd', 'a', 'c'])
  })

  it('keeps catalog order inside each group', () => {
    const list = [model('z', false), model('y', false), model('x', true), model('w', true)]
    expect(ids(enabledFirst(list))).toEqual(['x', 'w', 'z', 'y'])
  })

  it('is a no-op when everything is enabled (or everything is not)', () => {
    const on = [model('a', true), model('b', true)]
    const off = [model('a', false), model('b', false)]
    expect(ids(enabledFirst(on))).toEqual(['a', 'b'])
    expect(ids(enabledFirst(off))).toEqual(['a', 'b'])
  })

  it('does not mutate the input', () => {
    const list = [model('a', false), model('b', true)]
    enabledFirst(list)
    expect(ids(list)).toEqual(['a', 'b'])
  })
})
