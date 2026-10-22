export type SessionArrange = 'updated' | 'default' | 'name'

export type SidebarPrefs = {
  arrange: SessionArrange
  showArchived: boolean
  /** Project ids the user has expanded; all others stay collapsed (default). */
  expandedProjectIds: string[]
}

const STORAGE_KEY = 'waw:desktop:sidebar-prefs'

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = {
  arrange: 'updated',
  showArchived: false,
  expandedProjectIds: [],
}

const ARRANGES: SessionArrange[] = ['updated', 'default', 'name']

function normalizeIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))]
}

function normalize(raw: Partial<SidebarPrefs> | null | undefined): SidebarPrefs {
  const arrange = ARRANGES.includes(raw?.arrange as SessionArrange)
    ? (raw!.arrange as SessionArrange)
    : DEFAULT_SIDEBAR_PREFS.arrange
  return {
    arrange,
    showArchived: Boolean(raw?.showArchived),
    expandedProjectIds: normalizeIds(raw?.expandedProjectIds),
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

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function setSidebarPrefs(patch: Partial<SidebarPrefs>): SidebarPrefs {
  const next = normalize({ ...prefs, ...patch })
  if (
    next.arrange === prefs.arrange &&
    next.showArchived === prefs.showArchived &&
    sameIds(next.expandedProjectIds, prefs.expandedProjectIds)
  ) {
    return prefs
  }
  prefs = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    /* ignore quota */
  }
  emit()
  return prefs
}

export function isProjectExpanded(projectId: string): boolean {
  return prefs.expandedProjectIds.includes(projectId)
}

export function setProjectExpanded(projectId: string, expanded: boolean): SidebarPrefs {
  const has = prefs.expandedProjectIds.includes(projectId)
  if (has === expanded) return prefs
  const set = new Set(prefs.expandedProjectIds)
  if (expanded) set.add(projectId)
  else set.delete(projectId)
  return setSidebarPrefs({ expandedProjectIds: [...set] })
}

export function toggleProjectExpanded(projectId: string): SidebarPrefs {
  return setProjectExpanded(projectId, !isProjectExpanded(projectId))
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
