// UI 对话片：当前会话/工作区、会话列表刷新计数、全局 HITL、工作流 kickoff。
import { syncViewToHistory } from '../lib/app-route'
import {
  PARK_KEY,
  persistSessionId,
  persistWorkspaceId,
  readPersistedSessionId,
  readPersistedWorkspaceId,
} from '../lib/ui-storage'
import type { ConversationSlice, UiGet, UiSet } from './ui-state'

export function createConversationSlice(set: UiSet, get: UiGet): ConversationSlice {
  return {
    selectedAgentId: 'default',
    setSelectedAgentId: (id) => set({ selectedAgentId: id }),
    activeSessionId: readPersistedSessionId(),
    setActiveSessionId: (id) => {
      persistSessionId(id)
      set({ activeSessionId: id })
    },
    bindActiveSession: (id) => {
      persistSessionId(id)
      set((s) => ({
        activeSessionId: id,
        sessionSwitchNonce: s.sessionSwitchNonce + 1,
      }))
    },
    activeWorkspaceId: readPersistedWorkspaceId(),
    setActiveWorkspaceId: (id) => {
      persistWorkspaceId(id)
      set({ activeWorkspaceId: id })
    },
    sessionSwitchNonce: 0,
    // 跨片动作：切会话同时把路由切回聊天页。
    openChatSession: (sessionId) => {
      try {
        sessionStorage.removeItem(PARK_KEY)
      } catch {
        // ignore
      }
      persistSessionId(sessionId)
      syncViewToHistory('chat')
      set((s) => ({
        view: 'chat',
        activeSessionId: sessionId,
        sessionSwitchNonce: s.sessionSwitchNonce + 1,
      }))
    },
    sessionListNonce: 0,
    bumpSessionList: () => set((s) => ({ sessionListNonce: s.sessionListNonce + 1 })),
    globalHitl: null,
    setGlobalHitl: (h) => set({ globalHitl: h }),
    clearGlobalHitl: () => set({ globalHitl: null }),
    clearGlobalHitlByCallId: (callId) =>
      set((s) => (s.globalHitl?.callId === callId ? { globalHitl: null } : s)),
    clearGlobalHitlForSession: (sessionId) =>
      set((s) => (s.globalHitl?.sessionId === sessionId ? { globalHitl: null } : s)),
    pendingKickoff: null,
    setPendingKickoff: (k) => set({ pendingKickoff: k }),
    consumePendingKickoff: (sessionId) => {
      const k = get().pendingKickoff
      if (!k || k.sessionId !== sessionId) return null
      set({ pendingKickoff: null })
      return k
    },
  }
}
