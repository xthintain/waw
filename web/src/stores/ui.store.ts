import { create } from 'zustand'
import type { PendingHitl } from '@waw/shared-types'
import { type AppView, syncViewToHistory, viewFromPath } from '../lib/app-route'

export type { AppView }

export type PluginHubFilter = 'all' | 'mcp' | 'skill' | 'plugin' | 'hook'

export interface PendingKickoff {
  sessionId: string
  text: string
}

interface UiState {
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  view: AppView
  setView: (view: AppView, opts?: { history?: 'push' | 'replace' | 'none' }) => void
  /** 打开插件 Hub 时的 kind 筛选（slash $mcp/$skills 等） */
  pluginHubFilter: PluginHubFilter
  setPluginHubFilter: (filter: PluginHubFilter) => void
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
  historyExpanded: boolean
  setHistoryExpanded: (v: boolean) => void
  archiveExpanded: boolean
  setArchiveExpanded: (v: boolean) => void
  sessionListNonce: number
  bumpSessionList: () => void
  /** 模型 Hub 配置变更后递增，聊天页据此重载默认推理强度等 */
  llmHubEpoch: number
  bumpLlmHub: () => void
  /** 插件/工具集合变更后递增，ChatPage/PluginHub 据此重拉 plugin-hub */
  pluginHubEpoch: number
  bumpPluginHub: () => void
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

const SESSION_KEY = 'waw.sessionId'
const PARK_KEY = 'waw.parkedWorkspaceSessionId'
const WORKSPACE_KEY = 'waw.workspaceId'

export function persistSessionId(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id)
    else sessionStorage.removeItem(SESSION_KEY)
  } catch {
    // ignore
  }
}

export function readPersistedSessionId(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY)
  } catch {
    return null
  }
}

export function persistWorkspaceId(id: string | null): void {
  try {
    if (id) localStorage.setItem(WORKSPACE_KEY, id)
    else localStorage.removeItem(WORKSPACE_KEY)
  } catch {
    // ignore
  }
}

export function readPersistedWorkspaceId(): string | null {
  try {
    return localStorage.getItem(WORKSPACE_KEY)
  } catch {
    return null
  }
}

function initialView(): AppView {
  if (typeof window === 'undefined') return 'chat'
  return viewFromPath(window.location.pathname)
}

export const useUiStore = create<UiState>((set, get) => ({
  sidebarCollapsed: false,
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  view: initialView(),
  setView: (view, opts) => {
    const history = opts?.history ?? 'push'
    if (history !== 'none') syncViewToHistory(view, history)
    const prev = get().view
    if (prev === 'treeChat' && view !== 'treeChat') {
      let parked: string | null = get().activeSessionId
      try {
        const raw = sessionStorage.getItem(PARK_KEY)
        if (raw != null) {
          sessionStorage.removeItem(PARK_KEY)
          parked = raw || null
        }
      } catch {
        // ignore
      }
      persistSessionId(parked)
      set((s) => ({
        view,
        activeSessionId: parked,
        sessionSwitchNonce: s.sessionSwitchNonce + 1,
      }))
      return
    }
    set({ view })
  },
  pluginHubFilter: 'all',
  setPluginHubFilter: (filter) => set({ pluginHubFilter: filter }),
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
  historyExpanded: true,
  setHistoryExpanded: (v) => set({ historyExpanded: v }),
  archiveExpanded: false,
  setArchiveExpanded: (v) => set({ archiveExpanded: v }),
  sessionListNonce: 0,
  bumpSessionList: () => set((s) => ({ sessionListNonce: s.sessionListNonce + 1 })),
  llmHubEpoch: 0,
  bumpLlmHub: () => set((s) => ({ llmHubEpoch: s.llmHubEpoch + 1 })),
  pluginHubEpoch: 0,
  bumpPluginHub: () => set((s) => ({ pluginHubEpoch: s.pluginHubEpoch + 1 })),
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
}))
