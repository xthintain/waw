// 聊天区块的公共入口：只导出其它区块（工程树对话页）真正复用的组件。
//
// 工程树从这里取组件，而不是深引 ../chat/<文件>；聊天内部其它文件不在此列，
// 需要复用请先判断它是否属于「公共组件」再补充导出。
export { ChatCanvas } from './ChatCanvas'
export { ChatMainStage } from './PresentPanel'
export { GoalStatusBar } from './GoalStatusBar'
export { PlanSendConfirmModal } from './PlanSendConfirmModal'
export { SchedulesPanel } from './SchedulesPanel'
export { WorkspaceProjectModal } from './WorkspaceProjectModal'
export type { WorkspaceProjectFormValues } from './WorkspaceProjectModal'
