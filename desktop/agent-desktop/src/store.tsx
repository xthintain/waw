// 桌面壳的全局状态入口。
//
// 实现按职责拆在 ./store/ 下（actions / state / helpers / reducer / provider），
// 这里保持原有的导出面，页面与测试继续 `import { … } from '../store'`。
export type { Action } from './store/actions'
export { reducer } from './store/reducer'
export {
  EMPTY_USAGE,
  HISTORY_PAGE,
  HISTORY_PREWARM_PAGES,
  anotherSessionRunning,
  initialState,
  sessionOwnsRun,
  sessionRun,
  sessionUsage,
} from './store/state'
export { averageTokPerSec, liveTokPerSec } from './store/usage'
export { DesktopProvider, useDesktop } from './store/provider'
