import { describe, expect, it } from 'vitest'
import { initialState, reducer } from './store'

describe('tasks panel', () => {
  it('opens the dock', () => {
    const state = reducer(initialState(), { type: 'tasks-panel', open: true })
    expect(state.tasksPanelOpen).toBe(true)
  })

  it('closes without touching the dialog slot', () => {
    const opened = reducer(initialState(), { type: 'tasks-panel', open: true })
    const closed = reducer(opened, { type: 'tasks-panel', open: false })
    expect(closed.tasksPanelOpen).toBe(false)
    expect(closed.dialog).toBeNull()
  })
})
