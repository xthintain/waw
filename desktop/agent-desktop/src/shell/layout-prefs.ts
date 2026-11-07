/**
 * Shell column geometry the person sets by dragging or collapsing.
 *
 * The sidebar and the chat's right pane are widths the user owns, so they
 * survive a reload — unlike `sidePaneOpen`, which belongs to the reducer
 * because the escape key, the plugin dialog event and `/explore` all drive it.
 *
 * Bounds live here rather than in CSS so the drag, the keyboard step and the
 * stored value all agree; CSS only consumes the resulting pixels.
 */
export type LayoutPrefs = {
  /** Left workspace sidebar width in CSS px (unzoomed). */
  sidebarWidth: number
  sidebarCollapsed: boolean
  /** The chat's right pane width in CSS px (unzoomed). */
  paneWidth: number
}

const STORAGE_KEY = 'waw:desktop:layout'

export const SIDEBAR_DEFAULT_WIDTH = 260
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 420
export const PANE_DEFAULT_WIDTH = 312
export const PANE_MIN_WIDTH = 280
export const PANE_MAX_WIDTH = 640
/** The conversation column never goes below this, whatever the two panels ask. */
export const CHAT_MIN_WIDTH = 480
/** Narrower than this while dragging and the sidebar collapses on release. */
export const SIDEBAR_COLLAPSE_AT = 180

export const DEFAULT_LAYOUT_PREFS: LayoutPrefs = {
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarCollapsed: false,
  paneWidth: PANE_DEFAULT_WIDTH,
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Finite, in range; anything else falls back to the default (old JSON may lie). */
export function clampSidebarWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return SIDEBAR_DEFAULT_WIDTH
  return Math.round(clamp(value, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH))
}

export function clampPaneWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return PANE_DEFAULT_WIDTH
  return Math.round(clamp(value, PANE_MIN_WIDTH, PANE_MAX_WIDTH))
}

/**
 * Keep the conversation readable: a wide sidebar plus a wide pane must not eat
 * the chat. `available` is the width of the standard-mode row in CSS px.
 */
export function fitSidebarWidth(width: number, available: number): number {
  if (!Number.isFinite(available) || available <= 0) return clampSidebarWidth(width)
  const max = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, available - CHAT_MIN_WIDTH))
  return Math.round(clamp(width, SIDEBAR_MIN_WIDTH, max))
}

export function fitPaneWidth(width: number, available: number, sidebarWidth: number): number {
  const room = available - (sidebarWidth > 0 ? sidebarWidth : 0) - CHAT_MIN_WIDTH
  const max = Math.min(PANE_MAX_WIDTH, Math.max(PANE_MIN_WIDTH, room))
  return Math.round(clamp(width, PANE_MIN_WIDTH, max))
}

function normalize(raw: unknown): LayoutPrefs {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<LayoutPrefs>
  return {
    sidebarWidth: clampSidebarWidth(source.sidebarWidth),
    sidebarCollapsed: source.sidebarCollapsed === true,
    paneWidth: clampPaneWidth(source.paneWidth),
  }
}

function readRaw(): LayoutPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_LAYOUT_PREFS }
    return normalize(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_LAYOUT_PREFS }
  }
}

let prefs: LayoutPrefs =
  typeof localStorage === 'undefined' ? { ...DEFAULT_LAYOUT_PREFS } : readRaw()

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function getLayoutPrefs(): LayoutPrefs {
  return prefs
}

export function setLayoutPrefs(patch: Partial<LayoutPrefs>): LayoutPrefs {
  const next = normalize({ ...prefs, ...patch })
  if (
    next.sidebarWidth === prefs.sidebarWidth &&
    next.sidebarCollapsed === prefs.sidebarCollapsed &&
    next.paneWidth === prefs.paneWidth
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

export function setSidebarCollapsed(collapsed: boolean): LayoutPrefs {
  return setLayoutPrefs({ sidebarCollapsed: collapsed })
}

export function toggleSidebar(): LayoutPrefs {
  return setLayoutPrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })
}

export function subscribeLayoutPrefs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Tests only: drop the stored value and re-read the defaults. */
export function resetLayoutPrefs(): LayoutPrefs {
  prefs = { ...DEFAULT_LAYOUT_PREFS }
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  emit()
  return prefs
}
