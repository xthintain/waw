import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
} from 'react'
import {
  connectTuiHost,
  probeTuiHost,
  subscribeTuiHost,
  tuiCancel,
  tuiCompact,
  tuiFetchProjects,
  tuiFetchSessions,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiResume,
  tuiRun,
  tuiSetWorkspace,
  tuiSetReasoning,
} from './agent/tui-bridge'
import { dispatchTuiAgentEvent } from './agent/tui-feed-map'
import { messagesFromTuiBlocks } from './agent/tui-history'
import { startTuiLlmSync } from './agent/tui-llm-sync'
import { buildCommands, isBareKey, matchesEvent, type ResolvedCommand } from './command/registry'
import { emptySession, makeProject, PROJECTS, SESSIONS, stepsForDraft } from './fixtures'
import { playSteps } from './play'
import { dispatchSlash } from './slash/dispatch'
import { parseInvocation } from './slash/parse'
import { dispatchTuiSlash, TUI_SLASH_COMMANDS } from './slash/tui-commands'
import { formatWhen } from './sidebar/arrange'
import { bootPlugins, setExtrasHost } from './plugin/backend/boot'
import {
  getBackgroundImages,
  getPluginCommands,
  findPluginSlash,
  getPlugins,
  subscribePlugins,
  type RegisteredBackground,
} from './plugin/registry'
import type { BackgroundSelection, DesktopPlugin } from './plugin/types'
import { normalizeBackground } from './plugin/background-selection'
import type {
  AppState,
  ContextStats,
  DialogKind,
  Mode,
  Project,
  Session,
  Slot,
  Step,
  Surface,
  ToolCard,
} from './types'

export type Action =
  | { type: 'mode'; mode: Mode }
  | { type: 'dialog'; dialog: DialogKind }
  | { type: 'palette'; open: boolean }
  | { type: 'background'; background: BackgroundSelection | null }
  | { type: 'add-session'; session: Session }
  | { type: 'draft'; sessionId: string; draft: string }
  | { type: 'select-session'; id: string }
  | { type: 'select-project'; id: string }
  | { type: 'add-project'; project: Project; session: Session }
  | { type: 'toggle-session-pin'; id: string }
  | { type: 'toggle-session-archive'; id: string }
  | { type: 'delete-session'; id: string }
  | { type: 'toggle-project-pin'; id: string }
  | { type: 'toggle-project-archive'; id: string }
  | { type: 'delete-project'; id: string }
  | { type: 'running'; running: boolean; sessionId?: string }
  | { type: 'clear-transcript'; sessionId: string }
  | { type: 'user'; sessionId: string; id: string; text: string }
  | { type: 'assistant'; sessionId: string; id: string }
  | { type: 'assistant-text'; sessionId: string; text: string }
  | { type: 'assistant-text-append'; sessionId: string; text: string }
  /** One compact tip per run — replaces a prior tip instead of stacking duplicates. */
  | { type: 'assistant-compact-note'; sessionId: string; text: string }
  | { type: 'thinking-append'; sessionId: string; text: string }
  | { type: 'thinking-finish'; sessionId: string }
  | { type: 'replace-messages'; sessionId: string; messages: Session['messages'] }
  | { type: 'hydrate'; projects: Project[]; sessions: Session[]; activeSessionId: string }
  | { type: 'rebase-session-id'; fromId: string; toId: string }
  | { type: 'slot'; sessionId: string; slot: Slot | null }
  | { type: 'settle-slot'; sessionId: string }
  | { type: 'stream'; sessionId: string; text: string; fading: boolean }
  | { type: 'tool'; sessionId: string; tool: ToolCard }
  | { type: 'tool-done'; sessionId: string; id: string }
  | {
      type: 'tool-result'
      sessionId: string
      id: string
      result: string
      status?: 'done' | 'error'
      description?: string
      args?: string
    }
  | { type: 'active-surface'; sessionId: string; surface: Surface }
  | { type: 'run-phase'; phase: string | null }
  | { type: 'usage-metrics'; ctxUsed?: number; ctxCap?: number }
  | { type: 'context-stats'; sessionId: string; stats: Omit<ContextStats, 'updatedAt'> }

function initialState(): AppState {
  return {
    mode: 'standard',
    dialog: null,
    palette: false,
    background: readStoredBackground(),
    projects: PROJECTS,
    sessions: SESSIONS,
    activeSessionId: SESSIONS[0].id,
    contextBySession: {},
    running: false,
    runningSessionId: null,
    runPhase: null,
    runStartedAt: null,
    usage: { ctxUsed: 0, ctxCap: 0, outChars: 0, genActiveMs: 0, lastChunkAt: null },
  }
}

const BACKGROUND_KEY = 'waw:desktop:background'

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

/** Gaps longer than this between chunks are treated as tool/idle waits — not counted. */
const GEN_BURST_GAP_MS = 1500

function resetRunUsage(usage: AppState['usage']): AppState['usage'] {
  return { ...usage, outChars: 0, genActiveMs: 0, lastChunkAt: null }
}

function resetSessionUsage(usage: AppState['usage']): AppState['usage'] {
  return {
    ctxUsed: 0,
    ctxCap: usage.ctxCap,
    outChars: 0,
    genActiveMs: 0,
    lastChunkAt: null,
  }
}

/** Count only active generation bursts; skip tool-wait gaps. */
function noteOutput(usage: AppState['usage'], chars: number, now: number): AppState['usage'] {
  if (chars <= 0) return usage
  let genActiveMs = usage.genActiveMs
  if (usage.lastChunkAt != null) {
    const gap = now - usage.lastChunkAt
    if (gap > 0 && gap <= GEN_BURST_GAP_MS) genActiveMs += gap
  }
  return {
    ...usage,
    outChars: usage.outChars + chars,
    genActiveMs,
    lastChunkAt: now,
  }
}

/** Output tokens / active generation seconds. */
export function averageTokPerSec(usage: AppState['usage']): number | null {
  if (usage.outChars <= 0 || usage.genActiveMs <= 0) return null
  const tokens = Math.ceil(usage.outChars / 4)
  const seconds = Math.max(usage.genActiveMs, 400) / 1000
  return tokens / seconds
}

function updateSession(
  state: AppState,
  sessionId: string,
  update: (session: Session) => Session,
): AppState {
  return {
    ...state,
    sessions: state.sessions.map((session) =>
      session.id === sessionId ? update(session) : session,
    ),
  }
}

function touchSession(session: Session, at = Date.now()): Session {
  return { ...session, updatedAt: at, when: formatWhen(at, at) }
}

function pickActiveSessionId(
  sessions: Session[],
  preferredProjectId?: string,
  fallbackId?: string,
): string {
  if (fallbackId && sessions.some((session) => session.id === fallbackId)) return fallbackId
  const sameProject = preferredProjectId
    ? sessions.find((session) => session.projectId === preferredProjectId && !session.archived)
    : undefined
  if (sameProject) return sameProject.id
  const live = sessions.find((session) => !session.archived)
  return live?.id ?? sessions[0]?.id ?? ''
}

function ensureSessions(state: AppState): AppState {
  if (state.sessions.length > 0 && state.projects.length > 0) {
    const active =
      state.sessions.find((session) => session.id === state.activeSessionId) ?? state.sessions[0]
    return { ...state, activeSessionId: active.id }
  }
  const project =
    state.projects[0] ??
    makeProject({ id: 'demo', name: '示例项目', kind: 'local', location: '/tmp/demo' })
  const session = emptySession(project.id)
  return {
    ...state,
    projects: state.projects.length > 0 ? state.projects : [project],
    sessions: [session],
    activeSessionId: session.id,
  }
}

function patchAssistant(
  session: Session,
  update: (message: Session['messages'][number]) => Session['messages'][number],
): Session {
  const messages = [...session.messages]
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role === 'assistant') {
      messages[i] = update(message)
      return { ...session, messages }
    }
  }
  return session
}

function finishThinking(session: Session): Session {
  return patchAssistant(session, (message) => {
    const thinking = message.thinking ?? []
    if (thinking.length === 0) return message
    const last = thinking[thinking.length - 1]
    if (!last || last.status !== 'streaming') return message
    const next = [...thinking]
    next[next.length - 1] = { ...last, status: 'done', finishedAt: Date.now() }
    return { ...message, thinking: next }
  })
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'mode':
      return { ...state, mode: action.mode }
    case 'dialog':
      return { ...state, dialog: action.dialog }
    case 'palette':
      return { ...state, palette: action.open }
    case 'background':
      // Plugins can dispatch this through api.backgrounds.set; an unknown
      // scrim used to match no CSS rule and paint a fully opaque white panel.
      return { ...state, background: normalizeBackground(action.background) }
    case 'add-session':
      return {
        ...state,
        sessions: [...state.sessions, action.session],
        activeSessionId: action.session.id,
        dialog: null,
        palette: false,
        usage: resetSessionUsage(state.usage),
      }
    case 'draft':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        draft: action.draft,
      }))
    case 'select-session': {
      if (!state.sessions.some((session) => session.id === action.id)) return state
      const ctx = state.contextBySession[action.id]
      return {
        ...state,
        activeSessionId: action.id,
        dialog: null,
        usage: ctx
          ? {
              ...state.usage,
              ctxUsed: ctx.usedTokens,
              ctxCap: ctx.limitTokens,
              thresholdTokens: ctx.thresholdTokens,
              compressed: ctx.compressed,
              compressing: ctx.compressing,
            }
          : resetSessionUsage(state.usage),
      }
    }
    case 'select-project': {
      const session = state.sessions.find((item) => item.projectId === action.id)
      if (!session) return { ...state, dialog: null }
      return {
        ...state,
        activeSessionId: session.id,
        dialog: null,
        usage: resetSessionUsage(state.usage),
      }
    }
    case 'add-project':
      return {
        ...state,
        projects: [...state.projects, action.project],
        sessions: [...state.sessions, action.session],
        activeSessionId: action.session.id,
        dialog: null,
        usage: resetSessionUsage(state.usage),
      }
    case 'toggle-session-pin':
      return updateSession(state, action.id, (session) => ({
        ...session,
        pinned: !session.pinned,
      }))
    case 'toggle-session-archive':
      return updateSession(state, action.id, (session) => ({
        ...session,
        archived: !session.archived,
        pinned: session.archived ? session.pinned : false,
      }))
    case 'delete-session': {
      const target = state.sessions.find((session) => session.id === action.id)
      if (!target) return state
      const sessions = state.sessions.filter((session) => session.id !== action.id)
      return ensureSessions({
        ...state,
        sessions,
        activeSessionId: pickActiveSessionId(
          sessions,
          target.projectId,
          state.activeSessionId === action.id ? undefined : state.activeSessionId,
        ),
      })
    }
    case 'toggle-project-pin':
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === action.id ? { ...project, pinned: !project.pinned } : project,
        ),
      }
    case 'toggle-project-archive': {
      const project = state.projects.find((item) => item.id === action.id)
      if (!project) return state
      const archived = !project.archived
      return {
        ...state,
        projects: state.projects.map((item) =>
          item.id === action.id
            ? { ...item, archived, pinned: archived ? false : item.pinned }
            : item,
        ),
        sessions: state.sessions.map((session) =>
          session.projectId === action.id
            ? { ...session, archived, pinned: archived ? false : session.pinned }
            : session,
        ),
      }
    }
    case 'delete-project': {
      const projects = state.projects.filter((project) => project.id !== action.id)
      const sessions = state.sessions.filter((session) => session.projectId !== action.id)
      return ensureSessions({
        ...state,
        projects,
        sessions,
        activeSessionId: pickActiveSessionId(
          sessions,
          undefined,
          state.sessions.find((session) => session.id === state.activeSessionId)?.projectId ===
            action.id
            ? undefined
            : state.activeSessionId,
        ),
      })
    }
    case 'running': {
      if (action.running) {
        // Keep the original anchor when the stream re-asserts `run` (desktop
        // already set running before the host event). Resetting here made the
        // status timer jump backward mid-run.
        const fresh = !(state.running && state.runStartedAt != null)
        return {
          ...state,
          running: true,
          runningSessionId: action.sessionId ?? state.runningSessionId ?? state.activeSessionId,
          runStartedAt: fresh ? Date.now() : state.runStartedAt,
          runPhase: state.runPhase ?? '生成中',
          usage: fresh ? resetRunUsage(state.usage) : state.usage,
        }
      }
      const rate = averageTokPerSec(state.usage)
      const sessions =
        rate == null
          ? state.sessions
          : state.sessions.map((session) =>
              session.id === state.activeSessionId ? { ...session, avgTokPerSec: rate } : session,
            )
      return {
        ...state,
        running: false,
        runningSessionId: null,
        runStartedAt: null,
        sessions,
        usage: state.usage,
      }
    }
    case 'run-phase':
      return {
        ...state,
        runPhase: action.phase,
        runStartedAt: action.phase && !state.runStartedAt ? Date.now() : state.runStartedAt,
      }
    case 'clear-transcript':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        messages: [],
        slot: null,
        streamText: '',
        streamFading: false,
        readySurfaces: [],
        activeSurface: null,
        bodyLoaded: true,
      }))
    case 'user':
      return updateSession(state, action.sessionId, (session) =>
        touchSession({
          ...session,
          bodyLoaded: true,
          title:
            session.messages.length === 0
              ? action.text.slice(0, 24) || session.title
              : session.title,
          messages: [
            ...session.messages,
            { id: action.id, role: 'user', text: action.text, tools: [], thinking: [] },
          ],
        }),
      )
    case 'assistant':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        bodyLoaded: true,
        messages: [
          ...session.messages,
          { id: action.id, role: 'assistant', text: '', tools: [], thinking: [] },
        ],
      }))
    case 'assistant-text': {
      const target = state.sessions.find((item) => item.id === action.sessionId)
      const prevText =
        [...(target?.messages ?? [])].reverse().find((message) => message.role === 'assistant')
          ?.text ?? ''
      const delta = Math.max(0, action.text.length - prevText.length)
      return {
        ...updateSession(state, action.sessionId, (session) =>
          patchAssistant(session, (message) => ({ ...message, text: action.text })),
        ),
        usage: state.running ? noteOutput(state.usage, delta, Date.now()) : state.usage,
      }
    }
    case 'assistant-text-append':
      return {
        ...updateSession(state, action.sessionId, (session) => {
          const hasAssistant = session.messages.some((message) => message.role === 'assistant')
          const base = hasAssistant
            ? session
            : {
                ...session,
                messages: [
                  ...session.messages,
                  {
                    id: crypto.randomUUID(),
                    role: 'assistant' as const,
                    text: '',
                    tools: [],
                    thinking: [],
                  },
                ],
              }
          return patchAssistant(finishThinking(base), (message) => ({
            ...message,
            text: message.text + action.text,
          }))
        }),
        usage: state.running
          ? noteOutput(state.usage, action.text.length, Date.now())
          : state.usage,
      }
    case 'assistant-compact-note': {
      const line = `\n（提示）${action.text}\n`
      return {
        ...updateSession(state, action.sessionId, (session) => {
          const hasAssistant = session.messages.some((message) => message.role === 'assistant')
          const base = hasAssistant
            ? session
            : {
                ...session,
                messages: [
                  ...session.messages,
                  {
                    id: crypto.randomUUID(),
                    role: 'assistant' as const,
                    text: '',
                    tools: [],
                    thinking: [],
                  },
                ],
              }
          return patchAssistant(finishThinking(base), (message) => {
            // Drop earlier compact tips in this bubble so a multi-turn run
            // never stacks "已压缩 3 条…" lines on top of each other.
            const stripped = message.text.replace(
              /(?:\n)?（提示）(?:已压缩|已达 90%)[^\n]*\n?/g,
              '',
            )
            return { ...message, text: stripped + line }
          })
        }),
        usage: state.running ? noteOutput(state.usage, line.length, Date.now()) : state.usage,
      }
    }
    case 'thinking-append':
      return {
        ...updateSession(state, action.sessionId, (session) => {
          const hasAssistant = session.messages.some((message) => message.role === 'assistant')
          const base = hasAssistant
            ? session
            : {
                ...session,
                messages: [
                  ...session.messages,
                  {
                    id: crypto.randomUUID(),
                    role: 'assistant' as const,
                    text: '',
                    tools: [],
                    thinking: [],
                  },
                ],
              }
          return patchAssistant(base, (message) => {
            const thinking = [...(message.thinking ?? [])]
            const last = thinking[thinking.length - 1]
            if (last && last.status === 'streaming') {
              thinking[thinking.length - 1] = { ...last, text: last.text + action.text }
            } else {
              thinking.push({
                id: crypto.randomUUID(),
                text: action.text,
                status: 'streaming',
                startedAt: Date.now(),
              })
            }
            return { ...message, thinking }
          })
        }),
        usage: state.running
          ? noteOutput(state.usage, action.text.length, Date.now())
          : state.usage,
      }
    case 'thinking-finish':
      return updateSession(state, action.sessionId, (session) => finishThinking(session))
    case 'replace-messages':
      return updateSession(state, action.sessionId, (session) => {
        // 发送中 / 已有正文时勿被迟到的 resume 覆盖
        if (state.running || (session.bodyLoaded && session.messages.length > 0)) {
          return { ...session, bodyLoaded: true }
        }
        return {
          ...session,
          messages: action.messages.map((m) => ({ ...m, thinking: m.thinking ?? [] })),
          bodyLoaded: true,
          slot: null,
          streamText: '',
          streamFading: false,
        }
      })
    case 'hydrate': {
      // Don't steal focus / wipe bubbles mid-run or after the user already typed.
      if (state.running) return state
      const current = state.sessions.find((s) => s.id === state.activeSessionId)
      const keepFocus =
        current &&
        (current.messages.length > 0 || current.draft.trim().length > 0) &&
        !action.sessions.some((s) => s.id === current.id)
      if (keepFocus) {
        // Meta list arrived but active chat is a local/new session not yet in SQLite.
        const merged = [...action.sessions.filter((s) => s.id !== current.id), current]
        return {
          ...state,
          projects: action.projects.length > 0 ? action.projects : state.projects,
          sessions: merged,
          activeSessionId: current.id,
        }
      }
      return {
        ...state,
        projects: action.projects,
        sessions: action.sessions.map((incoming) => {
          const prev = state.sessions.find((s) => s.id === incoming.id)
          if (prev && (prev.bodyLoaded || prev.messages.length > 0)) {
            return {
              ...incoming,
              messages: prev.messages,
              bodyLoaded: prev.bodyLoaded,
              draft: prev.draft,
              slot: prev.slot,
              streamText: prev.streamText,
              streamFading: prev.streamFading,
              readySurfaces: prev.readySurfaces,
              activeSurface: prev.activeSurface,
            }
          }
          return incoming
        }),
        activeSessionId: action.sessions.some((s) => s.id === state.activeSessionId)
          ? state.activeSessionId
          : action.activeSessionId,
      }
    }
    case 'rebase-session-id': {
      if (action.fromId === action.toId) return state
      if (state.sessions.some((s) => s.id === action.toId)) {
        // Target already exists — just focus it and drop the placeholder.
        return {
          ...state,
          sessions: state.sessions.filter((s) => s.id !== action.fromId),
          activeSessionId:
            state.activeSessionId === action.fromId ? action.toId : state.activeSessionId,
        }
      }
      return {
        ...state,
        sessions: state.sessions.map((s) =>
          s.id === action.fromId ? { ...s, id: action.toId } : s,
        ),
        activeSessionId:
          state.activeSessionId === action.fromId ? action.toId : state.activeSessionId,
      }
    }
    case 'slot':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        slot: action.slot,
      }))
    case 'settle-slot':
      return updateSession(state, action.sessionId, (session) =>
        session.slot ? { ...session, slot: { ...session.slot, running: false } } : session,
      )
    case 'stream':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        streamText: action.text,
        streamFading: action.fading,
      }))
    case 'tool':
      return {
        ...updateSession(state, action.sessionId, (session) => {
          const ready = session.readySurfaces.includes(action.tool.surface)
            ? session.readySurfaces
            : [...session.readySurfaces, action.tool.surface]
          const withTool = patchAssistant(finishThinking(session), (message) => ({
            ...message,
            tools: [...message.tools, action.tool],
          }))
          return {
            ...withTool,
            readySurfaces: ready,
            activeSurface: action.tool.surface,
            slot: {
              key: action.tool.id,
              kind: 'tool',
              title: action.tool.name,
              description: action.tool.description,
              running: action.tool.status === 'running',
            },
          }
        }),
        // Tool args are not model generation — exclude from tok/s.
      }
    case 'usage-metrics':
      return {
        ...state,
        usage: {
          ...state.usage,
          ctxUsed: action.ctxUsed ?? state.usage.ctxUsed,
          ctxCap: action.ctxCap ?? state.usage.ctxCap,
        },
      }
    case 'context-stats': {
      const stats: ContextStats = { ...action.stats, updatedAt: Date.now() }
      const contextBySession = { ...state.contextBySession, [action.sessionId]: stats }
      if (action.sessionId !== state.activeSessionId) {
        return { ...state, contextBySession }
      }
      return {
        ...state,
        contextBySession,
        usage: {
          ...state.usage,
          ctxUsed: stats.usedTokens,
          ctxCap: stats.limitTokens,
          thresholdTokens: stats.thresholdTokens,
          compressed: stats.compressed,
          compressing: stats.compressing,
        },
      }
    }
    case 'tool-done':
      return updateSession(state, action.sessionId, (session) => {
        const next = patchAssistant(session, (message) => ({
          ...message,
          tools: message.tools.map((tool) =>
            tool.id === action.id ? { ...tool, status: 'done' } : tool,
          ),
        }))
        const slot =
          next.slot && next.slot.key === action.id ? { ...next.slot, running: false } : next.slot
        return { ...next, slot }
      })
    case 'tool-result':
      return updateSession(state, action.sessionId, (session) => {
        const next = patchAssistant(session, (message) => ({
          ...message,
          tools: message.tools.map((tool) =>
            tool.id === action.id
              ? {
                  ...tool,
                  status: action.status ?? 'done',
                  result: action.result,
                  ...(action.description ? { description: action.description } : {}),
                  ...(action.args !== undefined ? { args: action.args } : {}),
                }
              : tool,
          ),
        }))
        const slot =
          next.slot && next.slot.key === action.id ? { ...next.slot, running: false } : next.slot
        return { ...next, slot }
      })
    case 'active-surface':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        activeSurface: action.surface,
      }))
    default:
      return state
  }
}

type DesktopApi = {
  state: AppState
  dispatch: Dispatch<Action>
  setMode: (mode: Mode) => void
  send: (text?: string) => void
  cancel: () => void
  session: Session
  project: Project | undefined
  commands: ResolvedCommand[]
  plugins: DesktopPlugin[]
  images: RegisteredBackground[]
}

const DesktopContext = createContext<DesktopApi | null>(null)

function isDesktopDemoMode(): boolean {
  const flag = (import.meta.env.VITE_DESKTOP_DEMO as string | undefined)?.trim()
  return flag === '1' || flag === 'true'
}

export function DesktopProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, initialState)
  const abortRef = useRef<AbortController | null>(null)
  const backgroundRef = useRef<BackgroundSelection | null>(null)
  const tuiLiveRef = useRef(false)
  const pendingBySessionRef = useRef(new Map<string, { id: string; name: string }[]>())
  const activeSessionRef = useRef(state.activeSessionId)
  const bodyLoadAbortRef = useRef<AbortController | null>(null)

  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)

  const session =
    state.sessions.find((item) => item.id === state.activeSessionId) ??
    state.sessions[0] ??
    emptySession(state.projects[0]?.id ?? 'default')
  const project = state.projects.find((item) => item.id === session.projectId)

  useEffect(() => {
    backgroundRef.current = state.background
    try {
      if (typeof localStorage === 'undefined') return
      if (state.background) {
        localStorage.setItem(BACKGROUND_KEY, JSON.stringify(state.background))
      } else {
        localStorage.removeItem(BACKGROUND_KEY)
      }
    } catch {
      // Storage full/unavailable: the choice still holds for this session.
    }
  }, [state.background])

  useEffect(() => {
    activeSessionRef.current = state.activeSessionId
  }, [state.activeSessionId])

  // Persist finished-run avg tok/s into meta.sqlite (overwrites prior value).
  const wasRunningRef = useRef(false)
  useEffect(() => {
    const was = wasRunningRef.current
    wasRunningRef.current = state.running
    if (!was || state.running) return
    const current = state.sessions.find((item) => item.id === state.activeSessionId) ?? null
    if (!current || current.avgTokPerSec == null) return
    void tuiPatchSessionMeta(current.id, { avgTokPerSec: current.avgTokPerSec })
  }, [state.running, state.activeSessionId, state.sessions])

  useEffect(() => {
    setExtrasHost({
      getBackground: () => backgroundRef.current,
      setBackground: (background) => {
        // Synchronous, so a plugin that calls current() right after set()
        // (apply → read scrim, command.enabled()) sees the new value rather
        // than the previous frame's.
        backgroundRef.current = background
        dispatch({ type: 'background', background })
      },
    })
    void bootPlugins()
  }, [])

  useEffect(() => {
    const onProject = (event: Event) => {
      const project = (event as CustomEvent<Project>).detail
      if (!project?.id || !project.name || project.kind !== 'remote') return
      dispatch({ type: 'add-project', project, session: emptySession(project.id) })
    }
    const onDialog = (event: Event) => {
      const detail = (event as CustomEvent<{ dialog?: DialogKind }>).detail
      if (!detail?.dialog) return
      dispatch({ type: 'dialog', dialog: detail.dialog })
    }
    window.addEventListener('waw-desktop-project', onProject)
    window.addEventListener('waw-desktop-dialog', onDialog)
    return () => {
      window.removeEventListener('waw-desktop-project', onProject)
      window.removeEventListener('waw-desktop-dialog', onDialog)
    }
  }, [])

  useEffect(() => {
    let unsubTui = () => {}
    let stopSync = () => {}
    let cancelled = false

    void (async () => {
      if (isDesktopDemoMode()) return

      // Runtime = TUI host. Model catalog stays in this browser.
      const tuiOk = await probeTuiHost()
      if (cancelled) return
      if (!tuiOk) return

      tuiLiveRef.current = true
      connectTuiHost()
      // Re-push SSH key passphrase after host (re)connect — bridge memory is process-local.
      void import('./settings/ssh-remote').then(({ getSshPassphrase }) => {
        const pass = getSshPassphrase()
        if (!pass) return
        return import('./shell/ssh-discover').then(({ syncSshPassphrase }) =>
          syncSshPassphrase(pass),
        )
      })
      stopSync = startTuiLlmSync()
      unsubTui = subscribeTuiHost({
        onEvent: (event) => {
          const buckets = pendingBySessionRef.current
          const active = activeSessionRef.current
          if (!buckets.has(active)) buckets.set(active, [])
          dispatchTuiAgentEvent(event, dispatch, {
            sessionId: active,
            pendingTools: buckets.get(active)!,
            pendingBySession: buckets,
          })
        },
        onStatus: (connected) => {
          if (connected) return
          dispatch({ type: 'running', running: false })
          dispatch({ type: 'run-phase', phase: null })
        },
      })

      // Hydrate sidebar from meta.sqlite only (no JSONL bodies).
      try {
        const [metaProjects, metaSessions] = await Promise.all([
          tuiFetchProjects(),
          tuiFetchSessions(),
        ])
        if (cancelled) return
        if (metaSessions.length === 0 && metaProjects.length === 0) return

        const projects: Project[] =
          metaProjects.length > 0
            ? metaProjects.map((p) => ({
                id: p.id,
                name: p.name,
                kind: p.kind,
                location: p.location,
                pinned: p.pinned,
                archived: p.archived,
                createdAt: p.createdAt,
              }))
            : state.projects

        const fallbackProjectId = projects[0]?.id ?? 'default'
        const now = Date.now()
        const sessions: Session[] = metaSessions.map((row) => ({
          ...emptySession(row.projectId || fallbackProjectId, row.title || '会话'),
          id: row.id,
          createdAt: row.createdAt || now,
          updatedAt: row.updatedAt || now,
          when: formatWhen(row.updatedAt || now, now),
          pinned: Boolean(row.pinned),
          archived: Boolean(row.archived),
          avgTokPerSec:
            typeof row.avgTokPerSec === 'number' && Number.isFinite(row.avgTokPerSec)
              ? row.avgTokPerSec
              : null,
          messages: [],
          bodyLoaded: false,
        }))

        if (sessions.length === 0) return

        const preferred = sessions.find((s) => !s.archived) ?? sessions[0]
        // Keep project cards collapsed by default — only the user's prefs expand them.
        dispatch({
          type: 'hydrate',
          projects,
          sessions,
          activeSessionId: preferred.id,
        })
      } catch {
        /* keep fixtures */
      }
    })()

    return () => {
      cancelled = true
      unsubTui()
      stopSync()
    }
  }, [])

  // Lazy-load JSONL body only when the user views a session (cancelled by send).
  const activeBodyLoaded = session.bodyLoaded
  useEffect(() => {
    if (!tuiLiveRef.current) return
    if (activeBodyLoaded || state.running) return
    const id = state.activeSessionId
    bodyLoadAbortRef.current?.abort()
    const ac = new AbortController()
    bodyLoadAbortRef.current = ac
    void tuiResume(id).then((loaded) => {
      if (ac.signal.aborted) return
      if (!loaded.ok || !loaded.blocks) {
        dispatch({ type: 'replace-messages', sessionId: id, messages: [] })
        return
      }
      dispatch({
        type: 'replace-messages',
        sessionId: id,
        messages: messagesFromTuiBlocks(loaded.blocks),
      })
    })
    return () => {
      ac.abort()
    }
  }, [state.activeSessionId, activeBodyLoaded, state.running])

  const images = useMemo(() => getBackgroundImages(plugins), [plugins])

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    const sessionId = activeSessionRef.current
    if (tuiLiveRef.current) void tuiCancel()
    dispatch({ type: 'thinking-finish', sessionId })
    dispatch({ type: 'running', running: false })
    dispatch({ type: 'settle-slot', sessionId })
    dispatch({ type: 'run-phase', phase: null })
  }, [dispatch])

  const newSession = useCallback(() => {
    if (!tuiLiveRef.current) {
      dispatch({ type: 'add-session', session: emptySession(session.projectId) })
      return
    }
    const projectId = session.projectId
    void tuiNewSession({ projectId, title: '新会话' }).then((created) => {
      if (created.id) void tuiPatchSessionMeta(created.id, { projectId, title: '新会话' })
      dispatch({
        type: 'add-session',
        session: emptySession(projectId, '新会话', created.id),
      })
    })
  }, [dispatch, session.projectId])

  const commands = useMemo(
    () =>
      buildCommands(
        {
          mode: state.mode,
          dialog: state.dialog,
          running: state.running,
          session,
          background: state.background,
          images,
          dispatch,
          abort: cancel,
          newSession,
        },
        getPluginCommands(plugins),
      ),
    [
      plugins,
      images,
      state.mode,
      state.dialog,
      state.running,
      state.background,
      session,
      cancel,
      newSession,
    ],
  )

  // Native tray menu (src-tauri/src/lib.rs) drives the same actions as the
  // in-app shortcuts. In a plain browser there is no Tauri runtime, so the
  // listener setup is best-effort.
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        const [offNew, offSettings] = await Promise.all([
          listen('tray:new-session', () => newSession()),
          listen('tray:settings', () => dispatch({ type: 'dialog', dialog: 'settings' })),
        ])
        if (disposed) {
          offNew()
          offSettings()
        } else {
          unlisten = () => {
            offNew()
            offSettings()
          }
        }
      } catch {
        /* no Tauri runtime */
      }
    })()
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [dispatch, newSession])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // IME composition: don't steal keys / confirm candidates as app shortcuts.
      if (event.isComposing || event.keyCode === 229) return

      if (event.key === 'Escape') {
        if (state.palette) {
          event.preventDefault()
          dispatch({ type: 'palette', open: false })
          return
        }
        if (state.dialog) {
          dispatch({ type: 'dialog', dialog: null })
          return
        }
      }
      if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        dispatch({ type: 'palette', open: !state.palette })
        return
      }

      const target = event.target
      const typing =
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        event.key !== 'Escape'
      for (const command of commands) {
        if (!command.keys || !command.enabled || command.conflictWith) continue
        if (state.palette && isBareKey(command.keys)) continue
        if (typing && isBareKey(command.keys)) continue
        if (!matchesEvent(event, command.keys)) continue
        event.preventDefault()
        command.run()
        return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [commands, state.palette, state.dialog])

  const api = useMemo<DesktopApi>(() => {
    const startDemo = (sessionId: string, steps: Step[]) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      dispatch({ type: 'running', running: true, sessionId })
      dispatch({ type: 'draft', sessionId, draft: '' })
      void playSteps(sessionId, steps, dispatch, controller.signal).finally(() => {
        if (abortRef.current !== controller) return
        dispatch({ type: 'running', running: false })
        dispatch({ type: 'settle-slot', sessionId })
      })
    }

    const startTui = (sessionId: string, text: string) => {
      // 取消迟到的 resume，避免覆盖本轮气泡
      bodyLoadAbortRef.current?.abort()
      dispatch({ type: 'running', running: true, sessionId })
      dispatch({ type: 'run-phase', phase: '生成中' })
      dispatch({ type: 'draft', sessionId, draft: '' })
      dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text })
      dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
      pendingBySessionRef.current.set(sessionId, [])
      void (async () => {
        let liveId = sessionId
        // 对齐 host 会话：已有 JSONL 则 resume；否则 new-session（立即分配 id）
        const resumed = await tuiResume(sessionId)
        if (resumed.contextStats) {
          dispatch({
            type: 'context-stats',
            sessionId,
            stats: {
              usedTokens: resumed.contextStats.usedTokens,
              limitTokens: resumed.contextStats.limitTokens,
              thresholdTokens: resumed.contextStats.thresholdTokens,
              compressed: resumed.contextStats.compressed,
              compressing: resumed.contextStats.compressing,
              enabled: resumed.contextStats.enabled,
            },
          })
        }
        if (!resumed.ok) {
          const projectId =
            state.sessions.find((item) => item.id === sessionId)?.projectId ?? session.projectId
          const created = await tuiNewSession({ projectId })
          if (created.id) {
            void tuiPatchSessionMeta(created.id, { projectId })
            if (created.id !== sessionId) {
              dispatch({ type: 'rebase-session-id', fromId: sessionId, toId: created.id })
              liveId = created.id
              activeSessionRef.current = created.id
            }
          }
        }
        const projectIdForWs =
          state.sessions.find((item) => item.id === liveId)?.projectId ??
          state.sessions.find((item) => item.id === sessionId)?.projectId
        const bound = state.projects.find((item) => item.id === projectIdForWs)
        await tuiSetWorkspace(bound?.kind === 'remote' ? bound.location : null)
        const ran = await tuiRun(text)
        if (ran.id && ran.id !== liveId) {
          dispatch({ type: 'rebase-session-id', fromId: liveId, toId: ran.id })
          liveId = ran.id
          activeSessionRef.current = ran.id
        }
        if (!ran.ok) {
          dispatch({ type: 'running', running: false })
          dispatch({ type: 'run-phase', phase: null })
          dispatch({
            type: 'assistant-text-append',
            sessionId: liveId,
            text: '\n\n（TUI host 未响应，请确认 `pnpm --filter @waw/tui host` 已启动）',
          })
        }
      })()
    }

    const replyLocal = (sessionId: string, userText: string, message: string) => {
      dispatch({ type: 'draft', sessionId, draft: '' })
      dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text: userText })
      dispatch({ type: 'assistant', sessionId, id: crypto.randomUUID() })
      dispatch({ type: 'assistant-text', sessionId, text: message })
    }

    return {
      state,
      dispatch,
      setMode: (mode) => dispatch({ type: 'mode', mode }),
      cancel,
      send: (override) => {
        let text = (override ?? session.draft).trim()
        if (!text || state.running) return

        const inv = parseInvocation(text)
        if (inv && inv.prefix === '/') {
          const pluginSlash = findPluginSlash(plugins, inv.command)
          if (pluginSlash && dispatchTuiSlash(inv.command, inv.args) == null) {
            void Promise.resolve()
              .then(() => pluginSlash.run(inv.args))
              .then((message) => {
                if (typeof message === 'string' && message.trim()) {
                  replyLocal(session.id, text, message)
                  return
                }
                dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              })
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err)
                replyLocal(session.id, text, `/${pluginSlash.name} 失败：${message}`)
              })
            return
          }
          const tui = dispatchTuiSlash(inv.command, inv.args)
          if (tui) {
            if (tui.kind === 'error' || tui.kind === 'help' || tui.kind === 'handled') {
              replyLocal(session.id, text, tui.message)
              return
            }
            if (tui.kind === 'clear') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              dispatch({ type: 'clear-transcript', sessionId: session.id })
              return
            }
            if (tui.kind === 'new_session') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              if (!tuiLiveRef.current) {
                dispatch({ type: 'add-session', session: emptySession(session.projectId) })
                return
              }
              const projectId = session.projectId
              void tuiNewSession({ projectId, title: '新会话' }).then((created) => {
                if (created.id) void tuiPatchSessionMeta(created.id, { projectId, title: '新会话' })
                dispatch({
                  type: 'add-session',
                  session: emptySession(projectId, '新会话', created.id),
                })
              })
              return
            }
            if (tui.kind === 'compact') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              void tuiCompact().then((res) => {
                const note =
                  res.note ??
                  (res.reason === 'disabled'
                    ? '压缩模块已禁用，/compact 未执行'
                    : res.reason === 'busy'
                      ? '当前有对话在进行，请稍后再试'
                      : res.reason === 'nothing'
                        ? '无需压缩：上下文未超过阈值，或已无可压缩的工具结果'
                        : '已压缩')
                replyLocal(session.id, text, note)
              })
              return
            }
            if (tui.kind === 'reasoning') {
              void tuiSetReasoning(tui.effort)
              replyLocal(session.id, text, `reasoning → ${tui.effort}`)
              return
            }
            if (tui.kind === 'open_settings') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              dispatch({ type: 'dialog', dialog: 'settings' })
              return
            }
            if (tui.kind === 'open_model') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              dispatch({ type: 'dialog', dialog: 'model' })
              return
            }
            if (tui.kind === 'resume') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              const resumeId = tui.id
              if (!resumeId) {
                void tuiFetchSessions().then((rows) => {
                  if (rows.length === 0) {
                    replyLocal(session.id, text, '没有可恢复的会话。')
                    return
                  }
                  replyLocal(
                    session.id,
                    text,
                    rows
                      .slice(0, 20)
                      .map(
                        (r) =>
                          `${r.id.slice(0, 8)}…  ${r.title || '(untitled)'}  ${new Date(r.updatedAt).toLocaleString()}`,
                      )
                      .join('\n') + '\n\n用法：/resume <id>',
                  )
                })
                return
              }
              void tuiResume(resumeId).then((loaded) => {
                if (loaded.contextStats) {
                  dispatch({
                    type: 'context-stats',
                    sessionId: resumeId,
                    stats: {
                      usedTokens: loaded.contextStats.usedTokens,
                      limitTokens: loaded.contextStats.limitTokens,
                      thresholdTokens: loaded.contextStats.thresholdTokens,
                      compressed: loaded.contextStats.compressed,
                      compressing: loaded.contextStats.compressing,
                      enabled: loaded.contextStats.enabled,
                    },
                  })
                }
                if (!loaded.ok || !loaded.blocks) {
                  replyLocal(session.id, text, loaded.message || `未找到会话 ${resumeId}`)
                  return
                }
                const messages = messagesFromTuiBlocks(loaded.blocks)
                const exists = state.sessions.some((s) => s.id === resumeId)
                if (exists) {
                  dispatch({ type: 'replace-messages', sessionId: resumeId, messages })
                  dispatch({ type: 'select-session', id: resumeId })
                } else {
                  dispatch({
                    type: 'add-session',
                    session: {
                      ...emptySession(session.projectId, loaded.title || '已恢复会话'),
                      id: resumeId,
                      messages,
                    },
                  })
                }
                replyLocal(session.id, text, `已恢复：${loaded.title || resumeId}`)
              })
              return
            }
          }

          // TUI host 只接 TUI_SLASH_COMMANDS；勿把 web 斜杠展开成 cmd::*/workflow 等未接线工具提示
          if (tuiLiveRef.current) {
            replyLocal(
              session.id,
              text,
              `「/${inv.command}」在桌面 TUI 运行时未接线。\n` +
                TUI_SLASH_COMMANDS.map((c) => `/${c.name} — ${c.description}`).join('\n'),
            )
            return
          }

          const result = dispatchSlash(inv, { sessionId: session.id })
          if (result.kind === 'error') {
            replyLocal(session.id, text, result.message)
            return
          }
          if (result.kind === 'expand' || result.kind === 'btw') {
            text = result.kind === 'expand' ? result.prompt : result.expanded
          } else if (result.kind === 'passthrough') {
            text = result.text
          } else if (
            result.kind === 'workflow' ||
            result.kind === 'goal_control' ||
            result.kind === 'plan_control' ||
            result.kind === 'open_panel'
          ) {
            replyLocal(
              session.id,
              text,
              result.kind === 'open_panel'
                ? '面板跳转尚未接到桌面端，请用设置 → 会话历史 / 模块。'
                : '该 web 斜杠命令依赖 gateway；桌面运行时走 TUI host，请用 /help 查看可用命令。',
            )
            return
          }
        }

        if (tuiLiveRef.current) startTui(session.id, text)
        else startDemo(session.id, stepsForDraft(text))
      },
      session,
      project,
      commands,
      plugins,
      images,
    }
  }, [state, session, project, commands, plugins, images, cancel])

  return <DesktopContext.Provider value={api}>{children}</DesktopContext.Provider>
}

export function useDesktop(): DesktopApi {
  const api = useContext(DesktopContext)
  if (!api) throw new Error('DesktopProvider missing')
  return api
}
