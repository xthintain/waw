// UI 外壳片：路由 view、侧栏折叠、插件 Hub 筛选与刷新计数。
import { syncViewToHistory, viewFromPath, type AppView } from '../lib/app-route'
import { PARK_KEY, persistSessionId } from '../lib/ui-storage'
import type { ShellSlice, UiGet, UiSet } from './ui-state'

function initialView(): AppView {
  if (typeof window === 'undefined') return 'chat'
  return viewFromPath(window.location.pathname)
}

export function createShellSlice(set: UiSet, get: UiGet): ShellSlice {
  return {
    sidebarCollapsed: false,
    toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
    view: initialView(),
    setView: (view, opts) => {
      const history = opts?.history ?? 'push'
      if (history !== 'none') syncViewToHistory(view, history)
      const prev = get().view
      // 跨片动作：离开工程树对话时把停靠的工作区会话还回画布。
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
    historyExpanded: true,
    setHistoryExpanded: (v) => set({ historyExpanded: v }),
    archiveExpanded: false,
    setArchiveExpanded: (v) => set({ archiveExpanded: v }),
    llmHubEpoch: 0,
    bumpLlmHub: () => set((s) => ({ llmHubEpoch: s.llmHubEpoch + 1 })),
    pluginHubEpoch: 0,
    bumpPluginHub: () => set((s) => ({ pluginHubEpoch: s.pluginHubEpoch + 1 })),
  }
}
