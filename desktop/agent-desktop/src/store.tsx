import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
} from 'react'
import {
  connectTuiHost,
  getTuiHostBase,
  probeTuiHost,
  subscribeTuiHost,
  tuiCancel,
  tuiCompact,
  tuiFetchProjects,
  tuiFetchHistory,
  tuiFetchSessions,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiRegenerate,
  tuiResume,
  tuiRun,
  tuiSetWorkspace,
  tuiUploadAttachment,
} from './agent/tui-bridge'
import { dispatchTuiAgentEvent } from './agent/tui-feed-map'
import { messagesFromTuiBlocks } from './agent/tui-history'
import {
  reasoningForSession,
  setSessionModelResolver,
  setSessionReasoningResolver,
  startTuiLlmSync,
  syncActiveModelToHost,
  syncActiveReasoningToHost,
} from './agent/tui-llm-sync'
import { toReasoningEffort } from './llm/reasoning'
import {
  getSessionModel,
  pruneSessionModels,
  rebaseSessionModel,
  setSessionModel,
} from './llm/session-models'
import {
  getSessionReasoning,
  rebaseSessionReasoning,
  setSessionReasoning,
} from './llm/session-reasoning'
import { activateModel, getLlmHub } from './llm/store'
import { buildCommands, isBareKey, matchesEvent, type ResolvedCommand } from './command/registry'
import { emptySession, makeProject, PROJECTS, SESSIONS, stepsForDraft } from './fixtures'
import { playSteps } from './play'
import { dispatchSlash } from './slash/dispatch'
import { parseInvocation } from './slash/parse'
import { dispatchTuiSlash, TUI_SLASH_COMMANDS } from './slash/tui-commands'
import { runWorkflowSlashAction } from './slash/workflow-action'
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
  HistoryCursor,
  MessageAttachment,
  Mode,
  Project,
  RunOutcome,
  Session,
  Slot,
  Step,
  Surface,
  ThinkingPart,
  ToolCard,
  UsageMeter,
} from './types'

/** Blocks per transcript page; "载入更早" walks back one page at a time. */
const HISTORY_PAGE = 60

export type Action =
  | { type: 'mode'; mode: Mode }
  | { type: 'dialog'; dialog: DialogKind; section?: string }
  | { type: 'palette'; open: boolean }
  | { type: 'background'; background: BackgroundSelection | null }
  | { type: 'add-session'; session: Session }
  | { type: 'rename-session'; id: string; title: string }
  | { type: 'session-model'; sessionId: string; modelId: string | null }
  | { type: 'draft'; sessionId: string; draft: string }
  | { type: 'select-session'; id: string }
  | { type: 'select-project'; id: string }
  | { type: 'add-project'; project: Project; session: Session }
  | { type: 'toggle-session-pin'; id: string }
  | { type: 'toggle-session-archive'; id: string }
  | { type: 'delete-session'; id: string }
  | { type: 'toggle-project-pin'; id: string }
  | { type: 'rename-project'; id: string; name: string }
  | { type: 'toggle-project-archive'; id: string }
  | { type: 'delete-project'; id: string }
  | { type: 'running'; running: boolean; sessionId?: string; startedAt?: number }
  | { type: 'clear-transcript'; sessionId: string }
  | { type: 'user'; sessionId: string; id: string; text: string; attachments?: MessageAttachment[] }
  | { type: 'attach'; sessionId: string; attachment: MessageAttachment }
  | { type: 'detach'; sessionId: string; id: string }
  | { type: 'attachments-clear'; sessionId: string }
  /** Regenerate: keep the user turn, drop the answer it got. */
  | { type: 'retry-start'; sessionId: string; id: string }
  | { type: 'assistant'; sessionId: string; id: string }
  | { type: 'assistant-text'; sessionId: string; text: string }
  | { type: 'assistant-text-append'; sessionId: string; text: string }
  | {
      type: 'assistant-stream-commit'
      sessionId: string
      text: string
      thinking: ThinkingPart[]
      /** Buffered output size, fed to the tok/s meter. */
      chars: number
    }
  /** One compact tip per run — replaces a prior tip instead of stacking duplicates. */
  | { type: 'assistant-compact-note'; sessionId: string; text: string }
  | { type: 'thinking-append'; sessionId: string; text: string }
  | { type: 'thinking-finish'; sessionId: string }
  | { type: 'replace-messages'; sessionId: string; messages: Session['messages'] }
  /**
   * A page from `/sessions/history`. `prepend` loads older blocks above the
   * transcript; otherwise it replaces the loaded tail (initial open).
   */
  | {
      type: 'history-page'
      sessionId: string
      messages: Session['messages']
      start: number
      hasMore: boolean
      prepend: boolean
    }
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
  /** Authoritative whole-run wall-clock from the host's `run_timing`. */
  | { type: 'run-timing'; sessionId: string; elapsedMs: number }
  /** How the run ended; `error` must not be overwritten by the later `done`. */
  | { type: 'run-outcome'; sessionId: string; outcome: RunOutcome }
  /** Web's `**[错误]** message` line, skipped when the block already said it. */
  | { type: 'assistant-error-note'; sessionId: string; text: string }
  | { type: 'assistant-interrupt-note'; sessionId: string; text: string }
  | { type: 'usage-metrics'; sessionId: string; ctxUsed?: number; ctxCap?: number }
  | { type: 'context-stats'; sessionId: string; stats: Omit<ContextStats, 'updatedAt'> }

/** Exported for the reducer tests; the app always starts through DesktopProvider. */
export function initialState(): AppState {
  return {
    mode: 'standard',
    dialog: null,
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
    lastRun: null,
  }
}

/** A conversation that has not run yet — never shared as mutable state. */
export const EMPTY_USAGE: UsageMeter = {
  ctxUsed: 0,
  ctxCap: 0,
  outChars: 0,
  genActiveMs: 0,
  lastChunkAt: null,
}

/** Only the run owner is "running" to the UI; the host still has a single run. */
export function sessionOwnsRun(state: AppState, sessionId: string): boolean {
  return state.running && state.runningSessionId === sessionId
}

/** The meter a conversation sees. Another conversation's run never leaks in. */
export function sessionUsage(state: AppState, sessionId: string): UsageMeter {
  return state.usageBySession[sessionId] ?? EMPTY_USAGE
}

function withUsage(
  state: AppState,
  sessionId: string,
  update: (usage: UsageMeter) => UsageMeter,
): AppState {
  const current = sessionUsage(state, sessionId)
  const next = update(current)
  if (next === current) return state
  return { ...state, usageBySession: { ...state.usageBySession, [sessionId]: next } }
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

function resetRunUsage(usage: UsageMeter): UsageMeter {
  return { ...usage, outChars: 0, genActiveMs: 0, lastChunkAt: null }
}

/** Count only active generation bursts; skip tool-wait gaps. */
function noteOutput(usage: UsageMeter, chars: number, now: number): UsageMeter {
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
export function averageTokPerSec(usage: UsageMeter): number | null {
  if (usage.outChars <= 0 || usage.genActiveMs <= 0) return null
  const tokens = Math.ceil(usage.outChars / 4)
  const seconds = Math.max(usage.genActiveMs, 400) / 1000
  return tokens / seconds
}

/**
 * Attribute generated output to the conversation that owns the run. A late
 * event from a previous run must not inflate the conversation on screen.
 */
function noteStreamOutput(state: AppState, sessionId: string, chars: number): AppState {
  if (!sessionOwnsRun(state, sessionId) || chars <= 0) return state
  return withUsage(state, sessionId, (usage) => noteOutput(usage, chars, Date.now()))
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

/**
 * Web's `**[错误]** message` line.
 *
 * The TUI kernel already streams `run failed · …` as a text block, and the host
 * follows it with the `error` event carrying the same message. Appending again
 * would print the failure twice; the substring check keeps the web formatting
 * for hosts that send only the event, and stays silent when the block won.
 */
function appendErrorNote(state: AppState, sessionId: string, message: string): AppState {
  const text = message.trim()
  if (!text) return state
  return updateSession(state, sessionId, (session) =>
    patchAssistant(session, (assistant) =>
      assistant.text.includes(text)
        ? assistant
        : { ...assistant, text: `${assistant.text}\n\n**[错误]** ${text}` },
    ),
  )
}

/**
 * Web's `*[已中断 · reason]*` marker.
 *
 * An abort has already streamed `run interrupted` from the kernel; the reason
 * is the only new fact, so the note is skipped when the transcript says it was
 * interrupted at all.
 */
function appendInterruptNote(state: AppState, sessionId: string, reason: string): AppState {
  return updateSession(state, sessionId, (session) =>
    patchAssistant(session, (assistant) =>
      /已中断|run interrupted/.test(assistant.text)
        ? assistant
        : { ...assistant, text: `${assistant.text}\n\n*[已中断 · ${reason}]*` },
    ),
  )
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

/** Exported for the reducer tests (pure state transitions, no React). */
export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'mode':
      return { ...state, mode: action.mode }
    case 'dialog':
      // `/tools`, `/plugins`, `/modules`, `/config` each name the panel they
      // mean. Keeping the section in state (not in Settings' local hook) means
      // the dialog opens where the command asked, not always on 通用.
      return {
        ...state,
        dialog: action.dialog,
        ...(action.dialog === 'settings' ? { settingsSection: action.section ?? '通用' } : {}),
      }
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
      }
    case 'draft':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        draft: action.draft,
      }))
    case 'rename-session':
      return updateSession(state, action.id, (session) =>
        session.title === action.title ? session : { ...session, title: action.title },
      )
    case 'session-model':
      return updateSession(state, action.sessionId, (session) =>
        session.modelId === action.modelId ? session : { ...session, modelId: action.modelId },
      )
    case 'select-session': {
      if (!state.sessions.some((session) => session.id === action.id)) return state
      // Usage and stats are read per conversation; switching only moves focus.
      return {
        ...state,
        activeSessionId: action.id,
        dialog: null,
      }
    }
    case 'select-project': {
      const session = state.sessions.find((item) => item.projectId === action.id)
      if (!session) return { ...state, dialog: null }
      return {
        ...state,
        activeSessionId: session.id,
        dialog: null,
      }
    }
    case 'add-project':
      return {
        ...state,
        projects: [...state.projects, action.project],
        sessions: [...state.sessions, action.session],
        activeSessionId: action.session.id,
        dialog: null,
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
    case 'rename-project':
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === action.id && project.name !== action.name
            ? { ...project, name: action.name }
            : project,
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
        const owner = action.sessionId ?? state.runningSessionId ?? state.activeSessionId
        // Re-asserting `run` mid-stream must not reset the clock or the meter.
        const fresh = !state.running || state.runningSessionId !== owner
        return {
          ...state,
          running: true,
          runningSessionId: owner,
          // `run_started.startedAt` is authoritative when present: a client that
          // reconnects mid-run must draw the real elapsed time, not zero.
          runStartedAt:
            fresh || state.runStartedAt == null
              ? (action.startedAt ?? Date.now())
              : state.runStartedAt,
          runPhase: fresh ? '生成中' : (state.runPhase ?? '生成中'),
          // A new run retires the previous outcome; the status line goes live.
          lastRun: fresh ? null : state.lastRun,
          usageBySession: fresh
            ? {
                ...state.usageBySession,
                [owner]: resetRunUsage(sessionUsage(state, owner)),
              }
            : state.usageBySession,
        }
      }
      // The run may end while the user is looking at another conversation.
      // The rate belongs to the run's owner, never to whatever is on screen.
      const owner = state.runningSessionId
      const ownerUsage = owner ? state.usageBySession[owner] : undefined
      const rate = ownerUsage ? averageTokPerSec(ownerUsage) : null
      const sessions =
        rate == null || !owner
          ? state.sessions
          : state.sessions.map((session) =>
              session.id === owner ? { ...session, avgTokPerSec: rate } : session,
            )
      return {
        ...state,
        running: false,
        runningSessionId: null,
        runStartedAt: null,
        runPhase: null,
        sessions,
      }
    }
    case 'run-phase': {
      // Streaming deltas re-label the phase many times a second; a same-value
      // phase must not give the whole tree a new state identity for nothing.
      const startedAtNeeded = Boolean(action.phase && state.running && !state.runStartedAt)
      if (action.phase === state.runPhase && !startedAtNeeded) return state
      return {
        ...state,
        runPhase: action.phase,
        runStartedAt: startedAtNeeded ? Date.now() : state.runStartedAt,
      }
    }
    case 'run-timing': {
      // Arrives with the closing block, before `run_ended`. Keep whatever
      // outcome was already known for THIS run; a later `run-outcome` refines it.
      const prev = state.lastRun
      const same = prev?.sessionId === action.sessionId
      return {
        ...state,
        lastRun: {
          sessionId: action.sessionId,
          outcome: same ? prev.outcome : 'done',
          elapsedMs: action.elapsedMs,
        },
      }
    }
    case 'run-outcome': {
      const prev = state.lastRun
      const same = prev?.sessionId === action.sessionId
      // `error` is terminal: `run_ended` (outcome `done`) follows it, and must
      // not repaint a failed run as a clean one.
      const outcome: RunOutcome =
        same && prev.outcome === 'error' && action.outcome === 'done' ? 'error' : action.outcome
      return {
        ...state,
        lastRun: {
          sessionId: action.sessionId,
          outcome,
          elapsedMs: same ? prev.elapsedMs : null,
        },
      }
    }
    case 'assistant-error-note':
      return appendErrorNote(state, action.sessionId, action.text)
    case 'assistant-interrupt-note':
      return appendInterruptNote(state, action.sessionId, action.text)
    case 'clear-transcript': {
      const historyBySession = { ...state.historyBySession }
      delete historyBySession[action.sessionId]
      return {
        ...updateSession(state, action.sessionId, (session) => ({
          ...session,
          messages: [],
          slot: null,
          streamText: '',
          streamFading: false,
          readySurfaces: [],
          activeSurface: null,
          bodyLoaded: true,
        })),
        historyBySession,
      }
    }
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
            {
              id: action.id,
              role: 'user',
              text: action.text,
              tools: [],
              thinking: [],
              ...(action.attachments?.length ? { attachments: action.attachments } : {}),
            },
          ],
        }),
      )
    case 'attach': {
      const list = state.attachmentsBySession[action.sessionId] ?? []
      // Content-addressed on the host: the same bytes are one attachment.
      if (list.some((item) => item.id === action.attachment.id)) return state
      return {
        ...state,
        attachmentsBySession: {
          ...state.attachmentsBySession,
          [action.sessionId]: [...list, action.attachment],
        },
      }
    }
    case 'detach': {
      const list = state.attachmentsBySession[action.sessionId]
      if (!list) return state
      return {
        ...state,
        attachmentsBySession: {
          ...state.attachmentsBySession,
          [action.sessionId]: list.filter((item) => item.id !== action.id),
        },
      }
    }
    case 'attachments-clear': {
      if (!state.attachmentsBySession[action.sessionId]) return state
      const next = { ...state.attachmentsBySession }
      delete next[action.sessionId]
      return { ...state, attachmentsBySession: next }
    }
    case 'retry-start':
      return updateSession(state, action.sessionId, (session) => {
        // Web's regenerate: keep the last user turn, drop everything the model
        // said after it (tool cards included) and start a fresh answer.
        let lastUser = -1
        for (let i = session.messages.length - 1; i >= 0; i -= 1) {
          if (session.messages[i]?.role === 'user') {
            lastUser = i
            break
          }
        }
        if (lastUser < 0) return session
        return {
          ...session,
          bodyLoaded: true,
          messages: [
            ...session.messages.slice(0, lastUser + 1),
            { id: action.id, role: 'assistant', text: '', tools: [], thinking: [] },
          ],
        }
      })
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
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          patchAssistant(session, (message) => ({ ...message, text: action.text })),
        ),
        action.sessionId,
        delta,
      )
    }
    case 'assistant-text-append':
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) => {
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
        action.sessionId,
        action.text.length,
      )
    case 'assistant-stream-commit':
      // Streaming deltas accumulate in the stream store and land here as one
      // commit per boundary (tool card / meta / run end) — the reducer no
      // longer changes identity for every coalesced delta frame.
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) => {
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
            const text = message.text + action.text
            const thinking = action.thinking.length
              ? [...(message.thinking ?? []), ...action.thinking]
              : message.thinking
            return { ...message, text, thinking }
          })
        }),
        action.sessionId,
        action.chars,
      )
    case 'assistant-compact-note': {
      const line = `\n（提示）${action.text}\n`
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) => {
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
        action.sessionId,
        line.length,
      )
    }
    case 'thinking-append':
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) => {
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
        action.sessionId,
        action.text.length,
      )
    case 'thinking-finish':
      return updateSession(state, action.sessionId, (session) => finishThinking(session))
    case 'replace-messages':
      return updateSession(state, action.sessionId, (session) => {
        // 正在跑的会话 / 已有正文时勿被迟到的 resume 覆盖。别的会话在跑不影响本会话。
        if (
          sessionOwnsRun(state, action.sessionId) ||
          (session.bodyLoaded && session.messages.length > 0)
        ) {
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
    case 'history-page': {
      const target = state.sessions.find((item) => item.id === action.sessionId)
      if (!target) return state
      const cursor: HistoryCursor = { start: action.start, hasMore: action.hasMore }
      const historyBySession = { ...state.historyBySession, [action.sessionId]: cursor }
      // A late initial page must not overwrite a live turn; prepending older
      // blocks is always safe (they sit above everything already rendered).
      if (
        !action.prepend &&
        (sessionOwnsRun(state, action.sessionId) ||
          (target.bodyLoaded && target.messages.length > 0))
      ) {
        return { ...state, historyBySession }
      }
      const messages = action.prepend ? [...action.messages, ...target.messages] : action.messages
      return {
        ...state,
        historyBySession,
        sessions: state.sessions.map((item) =>
          item.id === action.sessionId
            ? action.prepend
              ? { ...item, messages, bodyLoaded: true }
              : touchSession({
                  ...item,
                  messages,
                  bodyLoaded: true,
                  slot: null,
                  streamText: '',
                  streamFading: false,
                })
            : item,
        ),
      }
    }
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
      // The id of a conversation can change mid-run (placeholder → persisted
      // run id). Everything keyed by that conversation must move with it, or
      // the live meter and the owner flag would be orphaned under the old id.
      const { [action.fromId]: movedContext, ...restContext } = state.contextBySession
      const { [action.fromId]: movedUsage, ...restUsage } = state.usageBySession
      const { [action.fromId]: movedAttachments, ...restAttachments } = state.attachmentsBySession
      const { [action.fromId]: movedHistory, ...restHistory } = state.historyBySession
      const contextBySession = movedContext
        ? { ...restContext, [action.toId]: movedContext }
        : restContext
      const usageBySession = movedUsage ? { ...restUsage, [action.toId]: movedUsage } : restUsage
      const attachmentsBySession = movedAttachments
        ? { ...restAttachments, [action.toId]: movedAttachments }
        : restAttachments
      const historyBySession = movedHistory
        ? { ...restHistory, [action.toId]: movedHistory }
        : restHistory
      const activeSessionId =
        state.activeSessionId === action.fromId ? action.toId : state.activeSessionId
      const keyed = {
        contextBySession,
        usageBySession,
        attachmentsBySession,
        historyBySession,
        activeSessionId,
        runningSessionId:
          state.runningSessionId === action.fromId ? action.toId : state.runningSessionId,
      }
      if (state.sessions.some((s) => s.id === action.toId)) {
        // Target already exists — just focus it and drop the placeholder.
        return {
          ...state,
          ...keyed,
          sessions: state.sessions.filter((s) => s.id !== action.fromId),
        }
      }
      return {
        ...state,
        ...keyed,
        sessions: state.sessions.map((s) =>
          s.id === action.fromId ? { ...s, id: action.toId } : s,
        ),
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
      // Routed by the run's own session, not by what is on screen: the host
      // keeps streaming a background run while the user reads another chat.
      return withUsage(state, action.sessionId, (usage) => ({
        ...usage,
        ctxUsed: action.ctxUsed ?? usage.ctxUsed,
        ctxCap: action.ctxCap ?? usage.ctxCap,
      }))
    case 'context-stats': {
      const stats: ContextStats = { ...action.stats, updatedAt: Date.now() }
      const contextBySession = { ...state.contextBySession, [action.sessionId]: stats }
      // Mirror into that conversation's own meter. It used to mirror into the
      // active session's, which credited a background run's context to whichever
      // chat happened to be open.
      return withUsage({ ...state, contextBySession }, action.sessionId, (usage) => ({
        ...usage,
        ctxUsed: stats.usedTokens,
        ctxCap: stats.limitTokens,
        thresholdTokens: stats.thresholdTokens,
        compressed: stats.compressed,
        compressing: stats.compressing,
      }))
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
  /** Re-run the last user turn (web's "重新生成这一轮"). */
  regenerate: () => void
  /** Fetch the page of blocks before the transcript's current start. */
  loadOlder: () => void
  loadingOlder: boolean
  /** Stage one file for the active conversation; uploads to the host first. */
  attachFile: (file: File) => Promise<{ ok: boolean; message?: string }>
  detachAttachment: (id: string) => void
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
  const runningSessionRef = useRef<string | null>(state.runningSessionId)
  const activeSessionModelRef = useRef<string | null>(null)
  const bodyLoadAbortRef = useRef<AbortController | null>(null)
  const olderLoadRef = useRef(false)
  const [olderBusy, setOlderBusy] = useState(false)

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

  useEffect(() => {
    runningSessionRef.current = state.runningSessionId
  }, [state.runningSessionId])

  /**
   * Restore the conversation's own model on switch.
   *
   * The host has a single active model, so the pointer must move with the
   * conversation. Skipped while a DIFFERENT session is running: that run owns
   * the host's model, and retargeting it from the sidebar would be a silent
   * mid-run model change.
   */
  const activeSessionModel = session.modelId
  useEffect(() => {
    activeSessionModelRef.current = activeSessionModel
    if (!activeSessionModel) return
    if (state.running && state.runningSessionId !== state.activeSessionId) return
    if (getLlmHub().activeModelId === activeSessionModel) return
    void activateModel(activeSessionModel).then((result) => {
      if (result.ok) void syncActiveModelToHost()
    })
  }, [state.activeSessionId, state.running, state.runningSessionId, activeSessionModel])

  /**
   * Restore the conversation's own reasoning effort on switch.
   *
   * The host holds one effort for the whole process, exactly like the model
   * pointer. Pushing it here keeps the next run on this conversation's tier
   * instead of inheriting whatever the last chat selected. Skipped while a
   * different conversation is running — that run owns the host's effort.
   */
  useEffect(() => {
    if (state.running && state.runningSessionId !== state.activeSessionId) return
    void syncActiveReasoningToHost()
  }, [state.activeSessionId, state.running, state.runningSessionId])

  /**
   * Migrate conversations created before per-conversation model bindings.
   *
   * They carry `modelId: null`, and a null binding is resolved through the
   * global pointer at render/run time — which is exactly why one selection used
   * to move every conversation. Pin them once to the model currently in force.
   */
  useEffect(() => {
    const fallback = getLlmHub().activeModelId
    if (!fallback) return
    for (const item of state.sessions) {
      if (item.modelId) continue
      setSessionModel(item.id, fallback)
      dispatch({ type: 'session-model', sessionId: item.id, modelId: fallback })
    }
  }, [state.sessions, dispatch])

  // Persist finished-run avg tok/s into meta.sqlite. The rate belongs to the
  // conversation that ran, which may no longer be the one on screen.
  const wasRunningRef = useRef(false)
  const runOwnerRef = useRef<string | null>(null)
  useEffect(() => {
    if (state.running) {
      if (state.runningSessionId) runOwnerRef.current = state.runningSessionId
      wasRunningRef.current = true
      return
    }
    if (!wasRunningRef.current) return
    wasRunningRef.current = false
    const ownerId = runOwnerRef.current
    runOwnerRef.current = null
    if (!ownerId) return
    const owner = state.sessions.find((item) => item.id === ownerId)
    if (!owner || owner.avgTokPerSec == null) return
    void tuiPatchSessionMeta(owner.id, { avgTokPerSec: owner.avgTokPerSec })
  }, [state.running, state.runningSessionId, state.sessions])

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
      const modelId = getLlmHub().activeModelId
      const created = emptySession(project.id, '新会话', undefined, modelId)
      setSessionModel(created.id, modelId)
      dispatch({ type: 'add-project', project, session: created })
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
      setSessionModelResolver(() => activeSessionModelRef.current)
      setSessionReasoningResolver(() => {
        const id = activeSessionRef.current
        return id ? getSessionReasoning(id) : null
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
        // A conversation with no stored binding still needs its own model. Pin
        // the one it is implicitly using now, so a later switch elsewhere does
        // not drag it along through the global pointer.
        const defaultModelId = getLlmHub().activeModelId
        const sessions: Session[] = metaSessions.map((row) => ({
          ...emptySession(row.projectId || fallbackProjectId, row.title || '会话'),
          id: row.id,
          createdAt: row.createdAt || now,
          updatedAt: row.updatedAt || now,
          when: formatWhen(row.updatedAt || now, now),
          pinned: Boolean(row.pinned),
          archived: Boolean(row.archived),
          modelId: getSessionModel(row.id) ?? defaultModelId,
          avgTokPerSec:
            typeof row.avgTokPerSec === 'number' && Number.isFinite(row.avgTokPerSec)
              ? row.avgTokPerSec
              : null,
          messages: [],
          bodyLoaded: false,
        }))

        if (sessions.length === 0) return
        for (const session of sessions) {
          if (session.modelId) setSessionModel(session.id, session.modelId)
        }
        pruneSessionModels(sessions.map((s) => s.id))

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
      setSessionModelResolver(null)
      setSessionReasoningResolver(null)
    }
  }, [])

  // Lazy-load JSONL body only when the user views a session (cancelled by send).
  const activeBodyLoaded = session.bodyLoaded
  useEffect(() => {
    if (!tuiLiveRef.current) return
    if (activeBodyLoaded) return
    const id = state.activeSessionId
    // While a run is in flight the conversation loader must NOT adopt: POST
    // /resume flips the host's active session (feed.session → activeId) under
    // the running turn. The stored transcript is still readable — /sessions/
    // history is a pure disk read — and /run re-adopts via hasSession before
    // the next run, so peeking at another conversation loses nothing.
    const peekOnly = state.running
    bodyLoadAbortRef.current?.abort()
    const ac = new AbortController()
    bodyLoadAbortRef.current = ac
    void (async () => {
      let fallback: Session['messages'] = []
      if (!peekOnly) {
        const loaded = await tuiResume(id)
        if (ac.signal.aborted) return
        if (!loaded.ok || !loaded.blocks) {
          dispatch({ type: 'replace-messages', sessionId: id, messages: [] })
          return
        }
        fallback = messagesFromTuiBlocks(loaded.blocks)
      }
      // Open on the tail page and let the transcript ask for older blocks.
      const page = await tuiFetchHistory(id, { limit: HISTORY_PAGE })
      if (ac.signal.aborted) return
      if (page && page.blocks.length > 0) {
        dispatch({
          type: 'history-page',
          sessionId: id,
          prepend: false,
          messages: messagesFromTuiBlocks(page.blocks),
          start: page.start,
          hasMore: page.hasMore,
        })
        return
      }
      dispatch({ type: 'replace-messages', sessionId: id, messages: fallback })
    })()
    return () => {
      ac.abort()
    }
  }, [state.activeSessionId, activeBodyLoaded, state.running])

  const images = useMemo(() => getBackgroundImages(plugins), [plugins])

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    // Stop the run that owns the host, not whatever chat is on screen: Esc /
    // the stop button can be pressed after switching away mid-run.
    const sessionId = runningSessionRef.current ?? activeSessionRef.current
    if (tuiLiveRef.current) void tuiCancel()
    dispatch({ type: 'thinking-finish', sessionId })
    dispatch({ type: 'running', running: false })
    dispatch({ type: 'settle-slot', sessionId })
    dispatch({ type: 'run-phase', phase: null })
  }, [dispatch])

  const newSession = useCallback(() => {
    const modelId = getLlmHub().activeModelId
    if (!tuiLiveRef.current) {
      const created = emptySession(session.projectId, '新会话', undefined, modelId)
      setSessionModel(created.id, modelId)
      dispatch({ type: 'add-session', session: created })
      return
    }
    const projectId = session.projectId
    void tuiNewSession({ projectId, title: '新会话' }).then((created) => {
      if (created.id) void tuiPatchSessionMeta(created.id, { projectId, title: '新会话' })
      const local = emptySession(projectId, '新会话', created.id, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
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

    const startTui = (sessionId: string, text: string, attachments: MessageAttachment[] = []) => {
      // 取消迟到的 resume，避免覆盖本轮气泡
      bodyLoadAbortRef.current?.abort()
      dispatch({ type: 'running', running: true, sessionId })
      dispatch({ type: 'run-phase', phase: '生成中' })
      dispatch({ type: 'draft', sessionId, draft: '' })
      dispatch({ type: 'user', sessionId, id: crypto.randomUUID(), text, attachments })
      dispatch({ type: 'attachments-clear', sessionId })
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
              rebaseSessionModel(sessionId, created.id)
              rebaseSessionReasoning(sessionId, created.id)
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
        // The conversation's model must reach the host before the run starts:
        // the automatic push is fire-and-forget and would race the request.
        const boundModel =
          state.sessions.find((item) => item.id === liveId)?.modelId ??
          state.sessions.find((item) => item.id === sessionId)?.modelId ??
          null
        if (boundModel && getLlmHub().activeModelId !== boundModel) {
          await activateModel(boundModel)
        }
        await syncActiveModelToHost()
        // Same for reasoning: the host holds one effort, so it must be this
        // conversation's before the request leaves. Target `liveId` explicitly —
        // the user may have switched chats while resume was in flight.
        await syncActiveReasoningToHost(reasoningForSession(liveId))
        const ran = await tuiRun(text, attachments.map((item) => item.id).filter(Boolean))
        if (ran.id && ran.id !== liveId) {
          dispatch({ type: 'rebase-session-id', fromId: liveId, toId: ran.id })
          rebaseSessionModel(liveId, ran.id)
          rebaseSessionReasoning(liveId, ran.id)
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
      regenerate: () => {
        if (state.running) return
        const sessionId = session.id
        if (!session.messages.some((message) => message.role === 'user')) return
        if (!tuiLiveRef.current) {
          dispatch({
            type: 'assistant-text-append',
            sessionId,
            text: '\n\n（演示模式不支持重新生成，请连接 TUI host）',
          })
          return
        }
        // Web's regenerate: the host aborts whatever is running, drops the last
        // answer and re-runs the same user turn. Rebinding model/reasoning first
        // keeps the retry on this conversation's provider, not the previous one.
        abortRef.current?.abort()
        bodyLoadAbortRef.current?.abort()
        dispatch({ type: 'retry-start', sessionId, id: crypto.randomUUID() })
        dispatch({ type: 'running', running: true, sessionId })
        dispatch({ type: 'run-phase', phase: '生成中' })
        pendingBySessionRef.current.set(sessionId, [])
        void (async () => {
          const boundModel = session.modelId ?? getLlmHub().activeModelId
          if (boundModel && getLlmHub().activeModelId !== boundModel) {
            await activateModel(boundModel)
          }
          await syncActiveModelToHost()
          await syncActiveReasoningToHost(reasoningForSession(sessionId))
          const res = await tuiRegenerate(sessionId)
          if (!res.ok) {
            dispatch({ type: 'running', running: false })
            dispatch({ type: 'run-phase', phase: null })
            dispatch({
              type: 'assistant-text-append',
              sessionId,
              text: `\n\n（重新生成失败：${res.message ?? 'TUI host 未响应'}）`,
            })
          }
        })()
      },
      attachFile: async (file) => {
        if (!tuiLiveRef.current) return { ok: false, message: 'TUI host 未连接，无法上传附件' }
        const sessionId = session.id
        const uploaded = await tuiUploadAttachment(file, file.name)
        if (!uploaded.ok || !uploaded.attachment) {
          return { ok: false, message: uploaded.message ?? '上传失败' }
        }
        const stored = uploaded.attachment
        dispatch({
          type: 'attach',
          sessionId,
          attachment: {
            id: stored.id,
            name: stored.filename,
            size: stored.size,
            contentType: stored.contentType,
            ...(stored.contentType.startsWith('image/')
              ? { previewUrl: `${getTuiHostBase()}/attachments/${stored.id}` }
              : {}),
          },
        })
        return { ok: true }
      },
      detachAttachment: (id) => dispatch({ type: 'detach', sessionId: session.id, id }),
      loadOlder: () => {
        const sessionId = session.id
        const cursor = state.historyBySession[sessionId]
        if (!cursor?.hasMore || olderLoadRef.current) return
        olderLoadRef.current = true
        setOlderBusy(true)
        void tuiFetchHistory(sessionId, { before: cursor.start, limit: HISTORY_PAGE })
          .then((page) => {
            if (!page) return
            dispatch({
              type: 'history-page',
              sessionId,
              prepend: true,
              messages: messagesFromTuiBlocks(page.blocks),
              start: page.start,
              hasMore: page.hasMore,
            })
          })
          .finally(() => {
            olderLoadRef.current = false
            setOlderBusy(false)
          })
      },
      loadingOlder: olderBusy,
      send: (override) => {
        let text = (override ?? session.draft).trim()
        if (!text || state.running) return
        const staged = state.attachmentsBySession[session.id] ?? []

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
              // Bind to this conversation, not to the process-wide counter the
              // host happens to hold — otherwise the next switch inherits it.
              setSessionReasoning(session.id, toReasoningEffort(tui.effort))
              void syncActiveReasoningToHost()
              replyLocal(session.id, text, `reasoning → ${tui.effort}（本会话）`)
              return
            }
            if (tui.kind === 'open_settings') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              dispatch({ type: 'dialog', dialog: 'settings', section: tui.section })
              return
            }
            if (tui.kind === 'workflow') {
              dispatch({ type: 'draft', sessionId: session.id, draft: '' })
              void runWorkflowSlashAction(tui.action, { sessionId: session.id })
                .then((message) => replyLocal(session.id, text, message))
                .catch((err: unknown) => {
                  const message = err instanceof Error ? err.message : String(err)
                  replyLocal(session.id, text, `/workflow 失败：${message}`)
                })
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
          } else if (result.kind === 'workflow') {
            // Demo mode has no host run, but the workflow routes are independent
            // of the conversation — a connected host can still answer them.
            void runWorkflowSlashAction(result.action, { sessionId: session.id })
              .then((message) => replyLocal(session.id, text, message))
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err)
                replyLocal(session.id, text, `/workflow 失败：${message}`)
              })
            return
          } else if (result.kind === 'open_panel') {
            // The TUI opens a dedicated panel; the desktop shell has one Settings
            // surface, so the same command lands on the matching section instead
            // of telling the user to go find it.
            dispatch({
              type: 'dialog',
              dialog: 'settings',
              section: result.panel === 'workflows' ? '工作流' : '插件',
            })
            return
          } else if (result.kind === 'goal_control' || result.kind === 'plan_control') {
            replyLocal(
              session.id,
              text,
              '该 web 斜杠命令依赖 gateway；桌面运行时走 TUI host，请用 /help 查看可用命令。',
            )
            return
          }
        }

        if (tuiLiveRef.current) startTui(session.id, text, staged)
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
