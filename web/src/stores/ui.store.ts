// UI 全局状态：外壳片（路由/侧栏/筛选）与对话片（会话/HITL/kickoff）合成同一个 store。
//
// 对外仍是 `useUiStore` 单入口（既有选择器与持久化行为不变）；片内职责见
// ui-shell.slice.ts / ui-conversation.slice.ts，新增状态请归到对应片。
import { create } from 'zustand'
import { createShellSlice } from './ui-shell.slice'
import { createConversationSlice } from './ui-conversation.slice'
import type { UiState } from './ui-state'

export type { AppView, UiState } from './ui-state'
export type { PendingKickoff, PluginHubFilter } from './ui-state'
export {
  persistSessionId,
  readPersistedSessionId,
  persistWorkspaceId,
  readPersistedWorkspaceId,
} from '../lib/ui-storage'

export const useUiStore = create<UiState>()((set, get) => ({
  ...createShellSlice(set, get),
  ...createConversationSlice(set, get),
}))
