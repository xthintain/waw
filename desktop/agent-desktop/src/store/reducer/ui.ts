// reducer 分族 —— 外壳：模式、对话框、面板与背景。语义与原 switch 逐字一致。
import type { AppState } from '../../types'
import type { Action } from '../actions'
import { normalizeBackground } from '../../plugin/background-selection'

type UiAction = Extract<
  Action,
  { type: 'mode' | 'dialog' | 'side-pane' | 'report-open' | 'palette' | 'background' }
>

export function reduceUi(state: AppState, action: UiAction): AppState {
  switch (action.type) {
    case 'mode':
      return { ...state, mode: action.mode }
    case 'dialog':
      // `/tools`, `/plugins`, `/modules`, `/config` each name the panel they
      // mean. Keeping the section in state (not in Settings' local hook) means
      // the dialog opens where the command asked, not always on 通用.
      return {
        ...state,
        dialog: action.dialog,
        ...(action.dialog === 'settings' ? { settingsSection: action.section ?? '通用' } : {}),
      }
    case 'side-pane': {
      // The dock is not a dialog: it can stay open while the conversation runs.
      // A closing is a standing "not now" for this conversation; opening it
      // again (by hand) clears that, so a later report may open it once more.
      const sid = state.activeSessionId
      const dismissed = state.sidePaneDismissed.filter((id) => id !== sid)
      return {
        ...state,
        sidePaneOpen: action.open,
        sidePaneDismissed: action.open ? dismissed : [...dismissed, sid],
        // A parked reveal for this conversation is exactly what the reader
        // just declined — drop it rather than honour it on the next switch.
        reportRevealPending: action.open
          ? state.reportRevealPending
          : state.reportRevealPending.filter((id) => id !== sid),
      }
    }
    case 'report-open': {
      // Progress is shown where the report is: another conversation's block
      // must not pop a pane that would render empty. Focus mode has no dock.
      if (state.mode !== 'standard') return state
      if (state.sidePaneDismissed.includes(action.sessionId)) return state
      if (action.sessionId === state.activeSessionId) {
        if (state.sidePaneOpen) return state
        return {
          ...state,
          sidePaneOpen: true,
          reportRevealPending: state.reportRevealPending.filter((id) => id !== action.sessionId),
        }
      }
      // Off screen right now — the connect snapshot normally is. Park the
      // reveal; `revealReportPane` applies it when this conversation opens.
      if (state.reportRevealPending.includes(action.sessionId)) return state
      return {
        ...state,
        reportRevealPending: [...state.reportRevealPending, action.sessionId],
      }
    }
    case 'palette':
      return { ...state, palette: action.open }
    case 'background':
      // Plugins can dispatch this through api.backgrounds.set; an unknown
      // scrim used to match no CSS rule and paint a fully opaque white panel.
      return { ...state, background: normalizeBackground(action.background) }
    default:
      return state
  }
}
