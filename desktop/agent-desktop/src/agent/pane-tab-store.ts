/**
 * 副栏页签：设计树 / 任务与汇报。
 *
 * 页签是每个会话自己的偏好：同一会话重新打开时回到上次看的那一页。没有
 * 存过时按内容决定——有设计树就看树，否则看汇报。
 *
 * `requestDesignPaneFocus` 是模式坞的一次性请求：坞不能直接渲染副栏，只能
 * 请它打开设计树页签，并定位到指定节点（通常是第一个待确认节点）。
 */
export type PaneTab = `pane:${string}`

/** A tab id: the two built-ins plus any plugin pane (`pane:<plugin>:<id>`). */
export type SidePaneTab = 'design' | 'feed' | PaneTab

const TAB_KEY_PREFIX = 'waw.sidePaneTab.'

/** Stored values are untrusted: reject empties, whitespace and unbounded ids. */
export function isPaneTab(value: string | null): value is PaneTab {
  if (!value || !value.startsWith('pane:')) return false
  return value.length > 'pane:'.length && value.length <= 200 && !/\s/.test(value)
}

export type SidePaneTabContext = {
  /** The reader's stored choice, if any. */
  stored: SidePaneTab | null
  hasTree: boolean
  hasItems: boolean
  /** Namespaced ids of the plugin panes that are registered right now. */
  panes: readonly string[]
}

/**
 * Which tab the pane should show. A stored choice wins while it still exists;
 * otherwise the tree shows when there is one, and the rest feed is the
 * resting view. Plugin panes are never picked automatically: their entry
 * points (dock, command, slash) store the tab above, so pressing the
 * 任务与汇报 control must not mount an arbitrary plugin instead.
 */
export function resolveSidePaneTab(context: SidePaneTabContext): SidePaneTab {
  const { stored, hasTree, panes } = context
  if (stored === 'design' && hasTree) return 'design'
  if (stored === 'feed') return 'feed'
  if (stored && isPaneTab(stored) && panes.includes(stored)) return stored
  if (hasTree) return 'design'
  return 'feed'
}

const tabs = new Map<string, SidePaneTab>()
let version = 0
const listeners = new Set<() => void>()
let focusRequest: { sessionId: string; nodeId?: string; token: number } | null = null
let focusToken = 0
const consumed = new Map<string, number>()

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function subscribePaneTab(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getPaneTabVersion(): number {
  return version
}

/** The reader's choice for this conversation; null = follow the content. */
export function sidePaneTab(sessionId: string): SidePaneTab | null {
  const cached = tabs.get(sessionId)
  if (cached) return cached
  const stored = storage()?.getItem(`${TAB_KEY_PREFIX}${sessionId}`) ?? null
  if (stored === 'design' || stored === 'feed' || isPaneTab(stored)) {
    tabs.set(sessionId, stored)
    return stored
  }
  return null
}

export function setSidePaneTab(sessionId: string, tab: SidePaneTab): void {
  if (sidePaneTab(sessionId) === tab) return
  tabs.set(sessionId, tab)
  try {
    storage()?.setItem(`${TAB_KEY_PREFIX}${sessionId}`, tab)
  } catch {
    /* a preference is a nicety; blocked storage must not break the pane */
  }
  emit()
}

/** Open a plugin pane tab (the dock/command path). */
export function requestPaneTab(sessionId: string, tab: PaneTab): void {
  setSidePaneTab(sessionId, tab)
  emit()
}

/** Open the design tab and reveal one node (the first awaiting one by default). */
export function requestDesignPaneFocus(sessionId: string, nodeId?: string): void {
  focusToken += 1
  focusRequest = { sessionId, ...(nodeId ? { nodeId } : {}), token: focusToken }
  setSidePaneTab(sessionId, 'design')
  emit()
}

export function designPaneFocus(): typeof focusRequest {
  return focusRequest
}

/** True once per token: the pane marks a request served before acting on it. */
export function takeDesignPaneFocus(sessionId: string, token: number): { nodeId?: string } | null {
  if (consumed.get(sessionId) === token) return null
  if (!focusRequest || focusRequest.sessionId !== sessionId || focusRequest.token !== token) {
    return null
  }
  consumed.set(sessionId, token)
  return { ...(focusRequest.nodeId ? { nodeId: focusRequest.nodeId } : {}) }
}

/** Tests and a host switch get a clean slate. */
export function resetPaneTabs(): void {
  tabs.clear()
  consumed.clear()
  focusRequest = null
  focusToken = 0
  emit()
}
