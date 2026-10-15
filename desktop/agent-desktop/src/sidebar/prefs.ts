export type SessionArrange = 'updated' | 'default' | 'name'

export type SidebarPrefs = {
  arrange: SessionArrange
  showArchived: boolean
}

const STORAGE_KEY = 'waw:desktop:sidebar-prefs'

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = {
  arrange: 'updated',
  showArchived: false,
}

const ARRANGES: SessionArrange[] = ['updated', 'default', 'name']

function normalize(raw: Partial<SidebarPrefs> | null | undefined): SidebarPrefs {
  const arrange = ARRANGES.includes(raw?.arrange as SessionArrange)
    ? (raw!.arrange as SessionArrange)
    : DEFAULT_SIDEBAR_PREFS.arrange
  return {
    arrange,
    showArchived: Boolean(raw?.showArchived),
  }
}

function readRaw(): SidebarPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SIDEBAR_PREFS }
    return normalize(JSON.parse(raw) as Partial<SidebarPrefs>)
  } catch {
    return { ...DEFAULT_SIDEBAR_PREFS }
  }
}

let prefs = typeof localStorage === 'undefined' ? { ...DEFAULT_SIDEBAR_PREFS } : readRaw()

const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function getSidebarPrefs(): SidebarPrefs {
  return prefs
}

export function setSidebarPrefs(patch: Partial<SidebarPrefs>): SidebarPrefs {
  prefs = normalize({ ...prefs, ...patch })
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    /* ignore quota */
  }
  emit()
  return prefs
}

export function subscribeSidebarPrefs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const ARRANGE_LABEL: Record<SessionArrange, string> = {
  updated: '按更新时间',
  default: '默认排列',
  name: '按名称',
}
