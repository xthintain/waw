// 纯 reducer：Action → AppState。无 React，reducer 测试直接调用。

import { normalizeBackground } from '../plugin/background-selection'
import { AppState, ContextStats, HistoryCursor, RunOutcome } from '../types'
import type { Action } from './actions'
import {
  appendErrorNote,
  appendInterruptNote,
  ensureAssistant,
  ensureSessions,
  finishThinking,
  patchAssistant,
  pickActiveSessionId,
  touchSession,
  updateSession,
} from './session-mutations'
import { estimateTokens } from '../lib/token-estimate'
import { mergeChanges } from '../lib/file-edits'
import { averageTokPerSec, noteStreamOutput, resetRunUsage } from './usage'
import { sessionOwnsRun, sessionUsage, withUsage } from './state'
import { noteSurface, surfaceOfTool, withHistorySurfaces, withPrependedSurfaces } from './surfaces'

/**
 * Show the dock for the conversation now on screen when a report has already
 * spoken for it.
 *
 * `report-open` cannot always act on arrival: the host's connect snapshot is
 * sent before the sidebar has hydrated the conversation list, so the report
 * names an id that is not on screen yet. Parking the reveal there and applying
 * it here keeps the promise (progress becomes visible) without popping a pane
 * over somebody else's conversation.
 */
function revealReportPane(state: AppState): AppState {
  const id = state.activeSessionId
  if (state.mode !== 'standard' || state.sidePaneOpen) return state
  if (!state.reportRevealPending.includes(id)) return state
  const reportRevealPending = state.reportRevealPending.filter((item) => item !== id)
  if (state.sidePaneDismissed.includes(id)) return { ...state, reportRevealPending }
  return { ...state, sidePaneOpen: true, reportRevealPending }
}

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
    case 'side-pane': {
      // The dock is not a dialog: it can stay open while the conversation runs.
      // A closing is a standing "not now" for this conversation; opening it
      // again (by hand) clears that, so a later report may open it once more.
      const sid = state.activeSessionId
      const dismissed = state.sidePaneDismissed.filter((id) => id !== sid)
      return {
        ...state,
        sidePaneOpen: action.open,
        sidePaneDismissed: action.open ? dismissed : [...dismissed, sid],
        // A parked reveal for this conversation is exactly what the reader
        // just declined — drop it rather than honour it on the next switch.
        reportRevealPending: action.open
          ? state.reportRevealPending
          : state.reportRevealPending.filter((id) => id !== sid),
      }
    }
    case 'report-open': {
      // Progress is shown where the report is: another conversation's block
      // must not pop a pane that would render empty. Focus mode has no dock.
      if (state.mode !== 'standard') return state
      if (state.sidePaneDismissed.includes(action.sessionId)) return state
      if (action.sessionId === state.activeSessionId) {
        if (state.sidePaneOpen) return state
        return {
          ...state,
          sidePaneOpen: true,
          reportRevealPending: state.reportRevealPending.filter((id) => id !== action.sessionId),
        }
      }
      // Off screen right now — the connect snapshot normally is. Park the
      // reveal; `revealReportPane` applies it when this conversation opens.
      if (state.reportRevealPending.includes(action.sessionId)) return state
      return {
        ...state,
        reportRevealPending: [...state.reportRevealPending, action.sessionId],
      }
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
      return revealReportPane({
        ...state,
        activeSessionId: action.id,
        dialog: null,
      })
    }
    case 'select-project': {
      const session = state.sessions.find((item) => item.projectId === action.id)
      if (!session) return { ...state, dialog: null }
      return revealReportPane({
        ...state,
        activeSessionId: session.id,
        dialog: null,
      })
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
      const runTrailBySession = { ...state.runTrailBySession }
      delete runTrailBySession[action.id]
      return ensureSessions({
        ...state,
        sessions,
        runTrailBySession,
        reportRevealPending: state.reportRevealPending.filter((id) => id !== action.id),
        // Both lists are keyed by conversation; a deleted id must not linger.
        sidePaneDismissed: state.sidePaneDismissed.filter((id) => id !== action.id),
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
    case 'host-restart': {
      const owners = Object.keys(state.runsBySession)
      if (owners.length === 0) return state
      // The new process knows nothing about those turns, so their slots are
      // void. Reloading the body is what reconciles the transcript: the dead
      // host persisted up to its last checkpoint, and the tail the client saw
      // while streaming is no longer authoritative.
      let next: AppState = {
        ...state,
        runsBySession: {},
        running: false,
        runningSessionId: null,
        runStartedAt: null,
        runPhase: null,
      }
      for (const id of owners) {
        next = updateSession(next, id, (session) => ({
          ...session,
          bodyLoaded: false,
          slot: session.slot ? { ...session.slot, running: false } : session.slot,
        }))
      }
      return owners.includes(state.activeSessionId)
        ? {
            ...next,
            lastRun: {
              sessionId: state.activeSessionId,
              outcome: 'interrupted',
              elapsedMs: null,
            },
          }
        : next
    }
    case 'stream-gap': {
      // Same process, missing frames — and the gap is not tied to one
      // conversation: the replay buffer is shared, so any chat that was busy
      // while the client was away may be short a chunk. Flag EVERY idle
      // conversation whose body was loaded so its next open reloads from the
      // host's file. A live one is skipped: its in-memory tail is newer than
      // the checkpoint on disk, and replacing it now would lose more than the
      // gap did (it is repaired by the run's own blocks and the next reload).
      let next = state
      for (const session of state.sessions) {
        if (state.runsBySession[session.id] || !session.bodyLoaded) continue
        next = updateSession(next, session.id, (current) => ({ ...current, bodyLoaded: false }))
      }
      return next
    }
    case 'running': {
      if (action.running) {
        const owner = action.sessionId ?? state.runningSessionId ?? state.activeSessionId
        const prev = state.runsBySession[owner]
        // Re-asserting `run` mid-stream must not reset the clock or the meter.
        const fresh = !prev
        // `run_started.startedAt` is authoritative when present: a client that
        // reconnects mid-run must draw the real elapsed time, not zero.
        const startedAt =
          fresh || prev.startedAt == null ? (action.startedAt ?? Date.now()) : prev.startedAt
        const phase = fresh ? '生成中' : (prev.phase ?? '生成中')
        const active = state.activeSessionId === owner
        return {
          ...state,
          runsBySession: { ...state.runsBySession, [owner]: { startedAt, phase } },
          // A new run starts a new trail; the previous one stays readable only
          // until the next run in THIS conversation begins.
          runTrailBySession: fresh
            ? { ...state.runTrailBySession, [owner]: [] }
            : state.runTrailBySession,
          // Compatibility view of the ACTIVE conversation (see types.ts).
          ...(active
            ? {
                running: true,
                runningSessionId: owner,
                runStartedAt: startedAt,
                runPhase: phase,
              }
            : {}),
          // A new run retires the previous outcome; the status line goes live.
          lastRun: fresh && active ? null : state.lastRun,
          usageBySession: fresh
            ? {
                ...state.usageBySession,
                [owner]: resetRunUsage(sessionUsage(state, owner)),
              }
            : state.usageBySession,
        }
      }
      // Only the named conversation settles. Another chat's run keeps going —
      // that is the whole point of the per-session map.
      const owner = action.sessionId ?? state.runningSessionId
      const rest = { ...state.runsBySession }
      if (owner) delete rest[owner]
      const ownerUsage = owner ? state.usageBySession[owner] : undefined
      const rate = ownerUsage ? averageTokPerSec(ownerUsage) : null
      const sessions =
        rate == null || !owner
          ? state.sessions
          : state.sessions.map((session) =>
              session.id === owner ? { ...session, avgTokPerSec: rate } : session,
            )
      const active = owner ? state.activeSessionId === owner : true
      return {
        ...state,
        runsBySession: rest,
        sessions,
        ...(active
          ? { running: false, runningSessionId: null, runStartedAt: null, runPhase: null }
          : {}),
      }
    }
    case 'run-phase': {
      // Streaming deltas re-label the phase many times a second; a same-value
      // phase must not give the whole tree a new state identity for nothing.
      const owner = action.sessionId ?? state.runningSessionId ?? state.activeSessionId
      const prev = state.runsBySession[owner]
      const active = state.activeSessionId === owner
      if (prev?.phase === action.phase) return state
      const startedAtNeeded = Boolean(action.phase && prev && !prev.startedAt)
      const runsBySession = prev
        ? {
            ...state.runsBySession,
            [owner]: { ...prev, phase: action.phase },
          }
        : state.runsBySession
      return {
        ...state,
        runsBySession,
        ...(active
          ? {
              runPhase: action.phase,
              runStartedAt: startedAtNeeded ? Date.now() : state.runStartedAt,
            }
          : {}),
      }
    }
    case 'run-trail-push': {
      const prev = state.runTrailBySession[action.sessionId] ?? []
      // Streaming events repeat a phase many times a second; a step is a
      // CHANGE of what the run is doing, not another tick of the same label.
      if (prev[prev.length - 1]?.label === action.label) return state
      return {
        ...state,
        runTrailBySession: {
          ...state.runTrailBySession,
          [action.sessionId]: [...prev, { id: `t${prev.length + 1}`, label: action.label }],
        },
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
      // `/clear` clears the viewport; the status trail described it.
      const runTrailBySession = { ...state.runTrailBySession }
      delete runTrailBySession[action.sessionId]
      return {
        ...updateSession(state, action.sessionId, (session) => ({
          ...session,
          messages: [],
          slot: null,
          streamText: '',
          streamFading: false,
          readySurfaces: [],
          activeSurface: null,
          surfacePinned: false,
          bodyLoaded: true,
        })),
        historyBySession,
        runTrailBySession,
      }
    }
    case 'reload-session':
      // Keep the messages on screen until the new body lands; only the flag
      // changes, which is what wakes the provider's body loader.
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        bodyLoaded: false,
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
    case 'user-notice':
      // Same transcript slot as a typed message (the model read it in one), but
      // never the title: a task settling must not rename the conversation.
      return updateSession(state, action.sessionId, (session) =>
        touchSession({
          ...session,
          bodyLoaded: true,
          messages: [
            ...session.messages,
            { id: action.id, role: 'user', text: action.text, tools: [], thinking: [] },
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
        // The CUMULATIVE text is on hand, so charge only what this replacement
        // added rather than re-measuring the whole answer.
        { tokens: Math.max(0, estimateTokens(action.text) - estimateTokens(prevText)) },
      )
    }
    case 'assistant-text-append':
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(finishThinking(session), (message) => ({
            ...message,
            text: message.text + action.text,
          })),
        ),
        action.sessionId,
        action.text.length,
        { tokens: estimateTokens(action.text) },
      )
    case 'assistant-stream-commit':
      // Streaming deltas accumulate in the stream store and land here as one
      // commit per boundary (tool card / meta / run end) — the reducer no
      // longer changes identity for every coalesced delta frame.
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(session, (message) => {
            const text = message.text + action.text
            const thinking = action.thinking.length
              ? [...(message.thinking ?? []), ...action.thinking]
              : message.thinking
            return { ...message, text, thinking }
          }),
        ),
        action.sessionId,
        action.chars,
        // Both halves come with the buffer: the CJK-aware token count and the
        // generation time measured where the deltas actually arrived.
        { tokens: action.tokens, activeMs: action.activeMs },
      )
    case 'assistant-compact-note': {
      const line = `\n（提示）${action.text}\n`
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(finishThinking(session), (message) => {
            // Drop earlier compact tips in this bubble so a multi-turn run
            // never stacks "已压缩 3 条…" lines on top of each other.
            const stripped = message.text.replace(
              /(?:\n)?（提示）(?:已压缩|已达 90%)[^\n]*\n?/g,
              '',
            )
            return { ...message, text: stripped + line }
          }),
        ),
        action.sessionId,
        line.length,
        { tokens: estimateTokens(line) },
      )
    }
    case 'file-edits':
      // Its own turn's card: the host emits one tally per run, right before
      // the closing prose. Merging by path keeps a replay from doubling rows.
      return updateSession(state, action.sessionId, (session) =>
        ensureAssistant(finishThinking(session), (message) => ({
          ...message,
          changes: mergeChanges(message.changes, action.files),
        })),
      )
    case 'thinking-append':
      return noteStreamOutput(
        updateSession(state, action.sessionId, (session) =>
          ensureAssistant(session, (message) => {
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
          }),
        ),
        action.sessionId,
        action.text.length,
        { tokens: estimateTokens(action.text) },
      )
    case 'thinking-finish':
      return updateSession(state, action.sessionId, (session) => finishThinking(session))
    case 'replace-messages':
      return updateSession(state, action.sessionId, (session) => {
        // 正在跑的会话 / 已有正文时勿被迟到的 resume 覆盖。别的会话在跑不影响本会话。
        //
        // "Running" alone must NOT refuse the page: a client that joined late
        // has a run slot (replayed `state:run`) but no transcript yet, and
        // bailing there left the chat blank under a live turn. Protect rendered
        // messages, not the run claim.
        if (
          session.messages.length > 0 &&
          (sessionOwnsRun(state, action.sessionId) || session.bodyLoaded)
        ) {
          return { ...session, bodyLoaded: true }
        }
        const messages = action.messages.map((m) => ({ ...m, thinking: m.thinking ?? [] }))
        return {
          ...session,
          messages,
          bodyLoaded: true,
          slot: null,
          streamText: '',
          streamFading: false,
          ...withHistorySurfaces(session, messages),
        }
      })
    case 'history-page': {
      const target = state.sessions.find((item) => item.id === action.sessionId)
      if (!target) return state
      const cursor: HistoryCursor = { start: action.start, hasMore: action.hasMore }
      const historyBySession = { ...state.historyBySession, [action.sessionId]: cursor }
      // A late initial page must not overwrite a live turn; prepending older
      // blocks is always safe (they sit above everything already rendered).
      // Again the guard is "there is something to protect", not "a run is
      // claimed": a late joiner's run slot arrives before its transcript.
      if (
        !action.prepend &&
        target.messages.length > 0 &&
        (sessionOwnsRun(state, action.sessionId) || target.bodyLoaded)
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
              ? {
                  ...item,
                  messages,
                  bodyLoaded: true,
                  ...withPrependedSurfaces(item, messages),
                }
              : touchSession({
                  ...item,
                  messages,
                  bodyLoaded: true,
                  slot: null,
                  streamText: '',
                  streamFading: false,
                  ...withHistorySurfaces(item, messages),
                })
            : item,
        ),
      }
    }
    case 'hydrate': {
      // Don't steal focus / wipe bubbles mid-run or after the user already typed.
      // Only THIS conversation's run matters: another chat's turn must not stop
      // the sidebar from hydrating.
      if (state.runsBySession[state.activeSessionId]) return state
      const current = state.sessions.find((s) => s.id === state.activeSessionId)
      const keepFocus =
        current &&
        (current.messages.length > 0 || current.draft.trim().length > 0) &&
        !action.sessions.some((s) => s.id === current.id)
      if (keepFocus) {
        // Meta list arrived but active chat is a local/new session not yet in SQLite.
        const merged = [...action.sessions.filter((s) => s.id !== current.id), current]
        return revealReportPane({
          ...state,
          projects: action.projects.length > 0 ? action.projects : state.projects,
          sessions: merged,
          activeSessionId: current.id,
        })
      }
      return revealReportPane({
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
              surfacePinned: prev.surfacePinned,
            }
          }
          return incoming
        }),
        activeSessionId: action.sessions.some((s) => s.id === state.activeSessionId)
          ? state.activeSessionId
          : action.activeSessionId,
      })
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
      const { [action.fromId]: movedRun, ...restRuns } = state.runsBySession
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
      const runsBySession = movedRun ? { ...restRuns, [action.toId]: movedRun } : restRuns
      const activeSessionId =
        state.activeSessionId === action.fromId ? action.toId : state.activeSessionId
      const keyed = {
        contextBySession,
        usageBySession,
        attachmentsBySession,
        historyBySession,
        runsBySession,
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
          // `ensureAssistant`, not `patchAssistant`: a late-joining client's
          // transcript can still end on the user's turn when the first tool
          // result arrives, and the card had nowhere to land (it vanished and
          // only reappeared after a reload).
          const withTool = ensureAssistant(finishThinking(session), (message) => ({
            ...message,
            tools: [...message.tools, action.tool],
          }))
          return {
            ...withTool,
            ...noteSurface(session, surfaceOfTool(action.tool)),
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
        // The run card can be missing while its id is still "pending" in the
        // client (the `run` frame arrived before the transcript was loaded and
        // landed on a session that did not exist yet). Open the finished card
        // rather than dropping the only evidence the call happened.
        const known = session.messages.some((message) =>
          message.tools.some((tool) => tool.id === action.id),
        )
        const next =
          known || !action.name
            ? patchAssistant(session, (message) => ({
                ...message,
                tools: message.tools.map((tool) =>
                  tool.id === action.id
                    ? {
                        ...tool,
                        status: action.status ?? 'done',
                        result: action.result,
                        ...(action.description ? { description: action.description } : {}),
                        ...(action.args !== undefined ? { args: action.args } : {}),
                        ...(action.hooks?.length ? { hooks: action.hooks } : {}),
                        ...(action.durationMs !== undefined
                          ? { durationMs: action.durationMs }
                          : {}),
                        ...(action.diff ? { diff: action.diff } : {}),
                        ...(action.diffTruncated ? { diffTruncated: true } : {}),
                        ...(action.taskId || tool.taskId
                          ? { taskId: action.taskId ?? tool.taskId }
                          : {}),
                      }
                    : tool,
                ),
              }))
            : ensureAssistant(session, (message) => ({
                ...message,
                tools: [
                  ...message.tools,
                  {
                    id: action.id,
                    name: action.name!,
                    description: action.description ?? '',
                    status: action.status ?? 'done',
                    args: action.args ?? '',
                    result: action.result,
                    ...(action.hooks?.length ? { hooks: action.hooks } : {}),
                    ...(action.durationMs !== undefined ? { durationMs: action.durationMs } : {}),
                    ...(action.diff ? { diff: action.diff } : {}),
                    ...(action.diffTruncated ? { diffTruncated: true } : {}),
                    ...(action.taskId ? { taskId: action.taskId } : {}),
                  },
                ],
              }))
        const slot =
          next.slot && next.slot.key === action.id ? { ...next.slot, running: false } : next.slot
        // A call that finished as an apply-patch was already a console card
        // while running; now its patch makes the diff pane available.
        const upgraded = next.messages
          .flatMap((message) => message.tools)
          .find((tool) => tool.id === action.id)
        return {
          ...next,
          slot,
          ...(action.diff && upgraded ? noteSurface(next, surfaceOfTool(upgraded)) : {}),
        }
      })
    case 'active-surface':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        activeSurface: action.surface,
        // A hand-picked tab is an instruction, not a coincidence: stop moving
        // the stage under the user as new panes become ready.
        surfacePinned: true,
      }))
    default:
      return state
  }
}
