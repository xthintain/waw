import { describe, expect, it } from 'vitest'
import { toggleSupportedEffort, type EffortChoiceState } from './reasoning'

const state = (over: Partial<EffortChoiceState> = {}): EffortChoiceState => ({
  reasoningEnabled: true,
  supported: ['off', 'low', 'medium', 'high'],
  defaultEffort: 'medium',
  ...over,
})

describe('toggleSupportedEffort', () => {
  it('adds and removes a level like a multi-select', () => {
    expect(toggleSupportedEffort(state(), 'max').supported).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'max',
    ])
    expect(toggleSupportedEffort(state(), 'high').supported).toEqual(['off', 'low', 'medium'])
  })

  it('never empties the set — dropping the last level leaves off', () => {
    expect(toggleSupportedEffort(state({ supported: ['off', 'low'] }), 'low').supported).toEqual([
      'off',
    ])
  })

  it('clicking a real level switches a non-reasoning model on', () => {
    // The shape the shell derives for an unrecognised model id: one level, off,
    // reasoning disabled. Without this, the model config group is dead buttons.
    const unknown = state({
      reasoningEnabled: false,
      supported: ['off'],
      defaultEffort: 'off',
    })
    expect(toggleSupportedEffort(unknown, 'high')).toEqual({
      reasoningEnabled: true,
      supported: ['off', 'high'],
      defaultEffort: 'high',
    })
  })

  it('clicking off does not switch reasoning on by itself', () => {
    const parked = state({ reasoningEnabled: false, supported: ['off'], defaultEffort: 'off' })
    expect(toggleSupportedEffort(parked, 'off')).toEqual(parked)
  })

  it('keeps an existing default when it is still offered', () => {
    expect(toggleSupportedEffort(state(), 'low').defaultEffort).toBe('medium')
    expect(toggleSupportedEffort(state(), 'max').defaultEffort).toBe('medium')
  })

  it('moves the default off a level that was just deselected', () => {
    const next = toggleSupportedEffort(state({ defaultEffort: 'high' }), 'high')
    expect(next.defaultEffort).toBe('off')
    expect(next.supported).toContain(next.defaultEffort)
  })

  it('does not switch reasoning on when a level is removed', () => {
    const parked = state({
      reasoningEnabled: true,
      supported: ['off', 'high'],
      defaultEffort: 'high',
    })
    const next = toggleSupportedEffort(parked, 'high')
    expect(next.supported).toEqual(['off'])
    expect(next.defaultEffort).toBe('off')
  })
})
