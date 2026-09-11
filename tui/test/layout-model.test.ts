import { describe, expect, it } from 'vitest'
import { dock, dropEdgeFor, initialLayout, layoutReducer } from '../src/isolated/layout-model.js'

describe('layout-model (isolated — the error-prone engine)', () => {
  it('select sets the selection and clears any drag', () => {
    let s = layoutReducer(initialLayout(), { type: 'startDrag', id: 'workflow' })
    s = layoutReducer(s, { type: 'select', id: 'sessions' })
    expect(s.selected).toBe('sessions')
    expect(s.dragging).toBeNull()
  })

  it('startDrag registers the pane, selects it, and tracks a pointer', () => {
    let s = layoutReducer(initialLayout(), { type: 'startDrag', id: 'workflow' })
    expect(s.panes).toEqual([{ id: 'workflow', title: 'workflow' }])
    expect(s.selected).toBe('workflow')
    s = layoutReducer(s, { type: 'moveDrag', x: 500, y: 40 })
    expect(s.dragPos).toEqual({ x: 500, y: 40 })
  })

  it('drop docks the pane on an edge and clears the drag', () => {
    let s = layoutReducer(initialLayout(), { type: 'startDrag', id: 'workflow' })
    s = layoutReducer(s, { type: 'drop', edge: 'right' })
    expect(s.dragging).toBeNull()
    expect(s.dragPos).toBeNull()
    expect(s.panes).toContainEqual({ id: 'workflow', title: 'workflow', edge: 'right' })
  })

  it('drop on a null edge leaves panes in place', () => {
    let s = layoutReducer(initialLayout(), { type: 'startDrag', id: 'workflow' })
    s = layoutReducer(s, { type: 'drop', edge: null })
    expect(s.panes).toEqual([{ id: 'workflow', title: 'workflow' }])
    expect(s.dragging).toBeNull()
  })

  it('cancelDrag clears drag state', () => {
    let s = layoutReducer(initialLayout(), { type: 'startDrag', id: 'workflow' })
    s = layoutReducer(s, { type: 'cancelDrag' })
    expect(s.dragging).toBeNull()
    expect(s.dragPos).toBeNull()
  })

  it('dock relocates an existing pane to an edge', () => {
    const base = [
      { id: 'main', title: 'agent' },
      { id: 'workflow', title: 'workflow' },
    ]
    const withSide = dock(base, 'workflow', 'right')
    expect(withSide).toHaveLength(2)
    expect(withSide.find((p) => p.id === 'workflow')?.edge).toBe('right')
    // relocating keeps a single entry
    expect(dock(withSide, 'workflow', 'left')).toHaveLength(2)
    expect(dock(withSide, 'workflow', 'left').find((p) => p.id === 'workflow')?.edge).toBe('left')
  })

  it('dock with an unknown id is a no-op', () => {
    expect(dock([{ id: 'main', title: 'agent' }], 'ghost', 'left')).toHaveLength(1)
  })

  it('dropEdgeFor picks the nearest edge zone, null in the middle', () => {
    expect(dropEdgeFor({ x: 5, y: 50 }, 100, 100)).toBe('left')
    expect(dropEdgeFor({ x: 50, y: 50 }, 100, 100)).toBeNull()
    expect(dropEdgeFor({ x: 95, y: 50 }, 100, 100)).toBe('right')
    expect(dropEdgeFor({ x: 50, y: 95 }, 100, 100)).toBe('bottom')
  })
})
