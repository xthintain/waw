// 纯 reducer：Action → AppState。无 React，reducer 测试直接调用。
//
// 按 action 族分发到 ./reducer/*（外壳 / 会话 / 运行态 / 正文 / 工作表面）。
// 各族的 case 语义与原单文件逐字一致；这里只做族路由。
import type { AppState } from '../types'
import type { Action } from './actions'
import { reduceSessions } from './reducer/sessions'
import { reduceRuns } from './reducer/runs'
import { reduceTranscript } from './reducer/transcript'
import { reduceSurfaces } from './reducer/surfaces'
import { reduceUi } from './reducer/ui'

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'mode':
    case 'dialog':
    case 'side-pane':
    case 'report-open':
    case 'palette':
    case 'background':
      return reduceUi(state, action)
    case 'add-session':
    case 'attach-session':
    case 'draft':
    case 'rename-session':
    case 'session-model':
    case 'session-project':
    case 'select-session':
    case 'select-project':
    case 'add-project':
    case 'toggle-session-pin':
    case 'toggle-session-archive':
    case 'delete-session':
    case 'toggle-project-pin':
    case 'rename-project':
    case 'project-kind':
    case 'toggle-project-archive':
    case 'delete-project':
    case 'hydrate':
    case 'rebase-session-id':
      return reduceSessions(state, action)
    case 'host-restart':
    case 'host-lost':
    case 'stream-gap':
    case 'running':
    case 'run-phase':
    case 'run-trail-push':
    case 'run-trail-settle':
    case 'run-timing':
    case 'run-outcome':
      return reduceRuns(state, action)
    case 'assistant-error-note':
    case 'assistant-interrupt-note':
    case 'clear-transcript':
    case 'reload-session':
    case 'user':
    case 'user-notice':
    case 'attach':
    case 'detach':
    case 'attachments-clear':
    case 'retry-start':
    case 'assistant':
    case 'assistant-text':
    case 'assistant-text-append':
    case 'assistant-stream-commit':
    case 'assistant-compact-note':
    case 'file-edits':
    case 'thinking-append':
    case 'thinking-finish':
    case 'replace-messages':
    case 'history-page':
      return reduceTranscript(state, action)
    case 'slot':
    case 'settle-slot':
    case 'stream':
    case 'tool':
    case 'usage-metrics':
    case 'context-stats':
    case 'tool-done':
    case 'tool-result':
    case 'active-surface':
      return reduceSurfaces(state, action)
    default:
      return state
  }
}
