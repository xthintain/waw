// UI 全局状态的类型面，按用途分成两片：
// - shell：路由（view）、侧栏折叠、插件 Hub 筛选、各类刷新计数
// - conversation：当前会话/工作区、HITL 弹窗、工作流 kickoff
// 两片由 ui.store 合成同一个 store；跨片动作（离开工程树、打开会话）在各自 slice 内注明。
import type { PendingHitl } from '@waw/shared-types'
import type { AppView } from '../lib/app-route'

export type { AppView }

export type PluginHubFilter = 'all' | 'mcp' | 'skill' | 'plugin' | 'hook'

export interface PendingKickoff {
  sessionId: string
  text: string
}

export interface ShellSlice {
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  view: AppView
  setView: (view: AppView, opts?: { history?: 'push' | 'replace' | 'none' }) => void
  /** 打开插件 Hub 时的 kind 筛选（slash $mcp/$skills 等） */
  pluginHubFilter: PluginHubFilter
  setPluginHubFilter: (filter: PluginHubFilter) => void
  historyExpanded: boolean
  setHistoryExpanded: (v: boolean) => void
  archiveExpanded: boolean
  setArchiveExpanded: (v: boolean) => void
  /** 模型 Hub 配置变更后递增，聊天页据此重载默认推理强度等 */
  llmHubEpoch: number
  bumpLlmHub: () => void
  /** 插件/工具集合变更后递增，ChatPage/PluginHub 据此重拉 plugin-hub */
  pluginHubEpoch: number
  bumpPluginHub: () => void
}

export interface ConversationSlice {
  selectedAgentId: string
  setSelectedAgentId: (id: string) => void
  activeSessionId: string | null
  setActiveSessionId: (id: string | null) => void
  /** 切换当前画布会话并触发 sync（工程树节点对话用独立 session） */
  bindActiveSession: (id: string | null) => void
  /** 侧栏当前选中的工作区（新建对话挂靠） */
  activeWorkspaceId: string | null
  setActiveWorkspaceId: (id: string | null) => void
  sessionSwitchNonce: number
  openChatSession: (sessionId: string) => void
  sessionListNonce: number
  bumpSessionList: () => void
  /** 全局 HITL 待确认（任意页可弹窗）；null 表示无待确认 */
  globalHitl: PendingHitl | null
  setGlobalHitl: (h: PendingHitl | null) => void
  clearGlobalHitl: () => void
  /** 按 callId 收起（hitl_resolved / 多标签同意） */
  clearGlobalHitlByCallId: (callId: string) => void
  /** 按会话收起（sync 时本会话已无 awaiting_hitl） */
  clearGlobalHitlForSession: (sessionId: string) => void
  /** 工作流「运行」后一次性自动发送的启动消息 */
  pendingKickoff: PendingKickoff | null
  setPendingKickoff: (k: PendingKickoff | null) => void
  consumePendingKickoff: (sessionId: string) => PendingKickoff | null
}

export type UiState = ShellSlice & ConversationSlice

export type UiSet = (partial: Partial<UiState> | ((state: UiState) => Partial<UiState>)) => void
export type UiGet = () => UiState
