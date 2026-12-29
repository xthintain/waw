// 会话/运行状态的初始值与派生查询（纯函数，无 React）；用量记账见 ./usage.ts。
import { PROJECTS, SESSIONS } from '../fixtures'
import { readRunMetaMap } from '../lib/run-meta-store'
import { normalizeBackground } from '../plugin/background-selection'
import type { BackgroundSelection } from '../plugin/types'
import type { AppState, SessionRunState, UsageMeter } from '../types'

export const BACKGROUND_KEY = 'waw:desktop:background'

/**
 * The background choice is user state, not a plugin's private cache: persist it
 * at the shell level so a wallpaper chosen from ANY plugin (or the built-in
 * dropdown) survives a reload. `resolveBackground` still returns null when the
 * plugin that owned the image is gone, which falls back to the plain surface.
 */
function readStoredBackground(): BackgroundSelection | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(BACKGROUND_KEY)
    return raw ? normalizeBackground(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

/** Blocks per transcript page; "载入更早" walks back one page at a time. */
export const HISTORY_PAGE = 60
/**
 * Pages kept warm above the transcript.
 *
 * Fetching one page only when the user hits the top makes the gesture stall:
 * the spinner waits on disk, and after the prepend the viewport sits below the
 * top again with no scroll event left to fire. Two or three pages are warmed
 * ahead instead, so reaching the top finds rendered content and the next
 * warm-up runs while the user is still reading.
 */
export const HISTORY_PREWARM_PAGES = 3

export function initialState(): AppState {
  return {
    mode: 'standard',
    dialog: null,
    sidePaneOpen: false,
    sidePaneDismissed: [],
    reportRevealPending: [],
    palette: false,
    background: readStoredBackground(),
    projects: PROJECTS,
    sessions: SESSIONS,
    activeSessionId: SESSIONS[0].id,
    contextBySession: {},
    usageBySession: {},
    attachmentsBySession: {},
    historyBySession: {},
    running: false,
    runningSessionId: null,
    runPhase: null,
    runStartedAt: null,
    runsBySession: {},
    runTrailBySession: {},
    lastRun: null,
    lastRunMetaBySession: readRunMetaMap(),
  }
}

/** A conversation that has not run yet — never shared as mutable state. */
export const EMPTY_USAGE: UsageMeter = {
  ctxUsed: 0,
  ctxCap: 0,
  outChars: 0,
  outTokens: 0,
  genActiveMs: 0,
  lastChunkAt: null,
}

/** Only the run owner is "running" to the UI; the host still has a single run. */
export function sessionOwnsRun(state: AppState, sessionId: string): boolean {
  // The per-session map is the authority: two conversations may run at once.
  return Boolean(state.runsBySession[sessionId])
}

/** The live run of one conversation, or null when it is idle. */
export function sessionRun(state: AppState, sessionId: string): SessionRunState | null {
  return state.runsBySession[sessionId] ?? null
}

/** Is some conversation OTHER than this one running? (Host-global resources: model pointer, effort.) */
export function anotherSessionRunning(state: AppState, sessionId: string): boolean {
  return Object.keys(state.runsBySession).some((id) => id !== sessionId)
}

/** The meter a conversation sees. Another conversation's run never leaks in. */
export function sessionUsage(state: AppState, sessionId: string): UsageMeter {
  return state.usageBySession[sessionId] ?? EMPTY_USAGE
}

export function withUsage(
  state: AppState,
  sessionId: string,
  update: (usage: UsageMeter) => UsageMeter,
): AppState {
  const current = sessionUsage(state, sessionId)
  const next = update(current)
  if (next === current) return state
  return { ...state, usageBySession: { ...state.usageBySession, [sessionId]: next } }
}
