// 汇报面板的延迟展开：会话尚未上屏时先挂起，切过去再开。
import type { AppState } from '../../types'

/**
 * Show the dock for the conversation now on screen when a report has already
 * spoken for it.
 *
 * `report-open` cannot always act on arrival: the host's connect snapshot is
 * sent before the sidebar has hydrated the conversation list, so the report
 * names an id that is not on screen yet. Parking the reveal there and applying
 * it here keeps the promise (progress becomes visible) without popping a pane
 * over somebody else's conversation.
 */
export function revealReportPane(state: AppState): AppState {
  const id = state.activeSessionId
  if (state.mode !== 'standard' || state.sidePaneOpen) return state
  if (!state.reportRevealPending.includes(id)) return state
  const reportRevealPending = state.reportRevealPending.filter((item) => item !== id)
  if (state.sidePaneDismissed.includes(id)) return { ...state, reportRevealPending }
  return { ...state, sidePaneOpen: true, reportRevealPending }
}
