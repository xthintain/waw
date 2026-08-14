import { create } from 'zustand'

export type AppView = 'settings' | 'plugins' | 'workflows' | 'sessions' | 'chat'

export type PluginHubFilter = 'all' | 'mcp' | 'skill' | 'plugin'

export interface PendingKickoff {
  sessionId: string
  text: string
}

interface UiState {
  sidebarCollapsed: boolean
  toggleSidebar: () => void
  view: AppView
  setView: (view: AppView) => void
  /** 打开插件 Hub 时的 kind 筛选（slash $mcp/$skills 等） */
  pluginHubFilter: PluginHubFilter
  setPluginHubFilter: (filter: PluginHubFilter) => void
  selectedAgentId: string
  setSelectedAgentId: (id: string) => void
  activeSessionId: string | null
  setActiveSessionId: (id: string | null) => void
  sessionSwitchNonce: number
  openChatSession: (sessionId: string) => void
  historyExpanded: boolean
  setHistoryExpanded: (v: boolean) => void
  archiveExpanded: boolean
  setArchiveExpanded: (v: boolean) => void
  sessionListNonce: number
  bumpSessionList: () => void
  /** 工作流「运行」后一次性自动发送的启动消息 */
  pendingKickoff: PendingKickoff | null
  setPendingKickoff: (k: PendingKickoff | null) => void
  consumePendingKickoff: (sessionId: string) => PendingKickoff | null
}

const SESSION_KEY = 'waw.sessionId'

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

export const useUiStore = create<UiState>((set, get) => ({
  sidebarCollapsed: false,
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  view: 'chat',
  setView: (view) => set({ view }),
  pluginHubFilter: 'all',
  setPluginHubFilter: (filter) => set({ pluginHubFilter: filter }),
  selectedAgentId: 'default',
  setSelectedAgentId: (id) => set({ selectedAgentId: id }),
  activeSessionId: readPersistedSessionId(),
  setActiveSessionId: (id) => {
    persistSessionId(id)
    set({ activeSessionId: id })
  },
  sessionSwitchNonce: 0,
  openChatSession: (sessionId) => {
    persistSessionId(sessionId)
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
  pendingKickoff: null,
  setPendingKickoff: (k) => set({ pendingKickoff: k }),
  consumePendingKickoff: (sessionId) => {
    const k = get().pendingKickoff
    if (!k || k.sessionId !== sessionId) return null
    set({ pendingKickoff: null })
    return k
  },
}))
