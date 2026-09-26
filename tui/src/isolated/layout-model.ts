/**
 * 高风险点隔离：#1 布局引擎——选择覆盖层 / 拖拽 / VS Code 停靠。
 * 这是一个纯状态机（无 Ink 依赖），可独立单测；Ink 渲染层只做薄映射。
 * 后续在 layout-model 之上实现 selection overlay / drag reorder / dock 手势。
 */

export type PaneId = string
export type Edge = 'left' | 'right' | 'bottom'

export interface PaneMeta {
  id: PaneId
  title: string
  /** Where the pane is docked; undefined = the main center pane. */
  edge?: Edge
  /**
   * Width of the pane's content box in columns; undefined = the default.
   *
   * Needed because a pane that sizes itself to its content leaves the CENTER with
   * no way to know its own width — and the center's content, laid out at the full
   * terminal width, then paints over the pane. `layout/plan-panes` is what divides
   * the row; this is where the user's override for a pane lives, and it survives
   * a restart because it is part of the persisted layout.
   */
  width?: number
}

export interface DragPos {
  x: number
  y: number
}

export interface LayoutState {
  panes: PaneMeta[]
  selected: PaneId | null
  dragging: PaneId | null
  dragPos: DragPos | null
}

export type LayoutAction =
  | { type: 'select'; id: PaneId | null }
  | { type: 'startDrag'; id: PaneId }
  | { type: 'moveDrag'; x: number; y: number }
  | { type: 'drop'; edge: Edge | null }
  | { type: 'cancelDrag' }

export function initialLayout(): LayoutState {
  return { panes: [], selected: null, dragging: null, dragPos: null }
}

export function layoutReducer(state: LayoutState, action: LayoutAction): LayoutState {
  switch (action.type) {
    case 'select':
      return { ...state, selected: action.id, dragging: null, dragPos: null }
    case 'startDrag': {
      const has = state.panes.some((p) => p.id === action.id)
      return {
        ...state,
        panes: has ? state.panes : [...state.panes, { id: action.id, title: action.id }],
        dragging: action.id,
        selected: action.id,
      }
    }
    case 'moveDrag':
      return state.dragging ? { ...state, dragPos: { x: action.x, y: action.y } } : state
    case 'drop':
      return {
        ...state,
        panes: action.edge ? dock(state.panes, state.dragging, action.edge) : state.panes,
        dragging: null,
        dragPos: null,
      }
    case 'cancelDrag':
      return { ...state, dragging: null, dragPos: null }
  }
}

/** Move a pane onto a docking edge (append or relocate). Pure. */
export function dock(panes: PaneMeta[], id: PaneId | null, edge: Edge): PaneMeta[] {
  if (!id) return panes
  const rest = panes.filter((p) => p.id !== id)
  const pane = panes.find((p) => p.id === id)
  if (!pane) return panes
  return [...rest, { ...pane, edge }]
}

/** Which edges the dragged hotspot can drop on, given its pointer position vs. the viewport. */
export function dropEdgeFor(hot: DragPos, viewportW: number, viewportH: number): Edge | null {
  const edgeZone = 0.2
  if (hot.x <= viewportW * edgeZone) return 'left'
  if (hot.x >= viewportW * (1 - edgeZone)) return 'right'
  if (hot.y >= viewportH * (1 - edgeZone)) return 'bottom'
  return null
}

/** True when a pane is the dockable side pane vs. the main stream. */
export function isSidePane(panes: PaneMeta[], id: PaneId | null): boolean {
  return !!id && panes.find((p) => p.id === id)?.edge !== undefined
}
