import { describe, expect, it } from 'vitest'
import { initialState, reducer } from './store'

describe('tasks panel', () => {
  it('opens the dock', () => {
    const state = reducer(initialState(), { type: 'side-pane', open: true })
    expect(state.sidePaneOpen).toBe(true)
  })

  it('closes without touching the dialog slot', () => {
    const opened = reducer(initialState(), { type: 'side-pane', open: true })
    const closed = reducer(opened, { type: 'side-pane', open: false })
    expect(closed.sidePaneOpen).toBe(false)
    expect(closed.dialog).toBeNull()
  })
})
