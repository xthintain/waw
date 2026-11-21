/**
 * 副栏页签：设计树 / 任务与汇报。
 *
 * 页签是每个会话自己的偏好：同一会话重新打开时回到上次看的那一页。没有
 * 存过时按内容决定——有设计树就看树，否则看汇报。
 *
 * `requestDesignPaneFocus` 是模式坞的一次性请求：坞不能直接渲染副栏，只能
 * 请它打开设计树页签，并定位到指定节点（通常是第一个待确认节点）。
 */
export type SidePaneTab = 'design' | 'feed'

const TAB_KEY_PREFIX = 'waw.sidePaneTab.'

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
  const stored = storage()?.getItem(`${TAB_KEY_PREFIX}${sessionId}`)
  if (stored === 'design' || stored === 'feed') {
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
