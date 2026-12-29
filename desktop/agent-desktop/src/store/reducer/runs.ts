// reducer 分族 —— 运行态：宿主重启、流缺口、运行中/阶段、轨迹与收尾结果。
import type { AppState, RunOutcome } from '../../types'
import type { Action } from '../actions'
import { hasRunningTool, settleRunningTools, updateSession } from '../session-mutations'
import { averageTokPerSec, resetRunUsage } from '../usage'
import { sessionUsage } from '../state'

type RunsAction = Extract<
  Action,
  {
    type:
      | 'host-restart'
      | 'host-lost'
      | 'stream-gap'
      | 'running'
      | 'run-phase'
      | 'run-trail-push'
      | 'run-trail-settle'
      | 'run-timing'
      | 'run-outcome'
  }
>

function fallbackElapsedMs(state: AppState, sessionId: string, endedAt: number): number | null {
  const startedAt = state.runsBySession[sessionId]?.startedAt
  if (typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0) {
    return Math.max(0, endedAt - startedAt)
  }
  return null
}

export function reduceRuns(state: AppState, action: RunsAction): AppState {
  switch (action.type) {
    case 'host-restart': {
      // A brief socket drop (`onStatus(false)`) may have already cleared
      // `runsBySession` BEFORE `host_restarted` arrives. Check in-flight tools,
      // running slots, and any session IDs remembered from the disconnect too —
      // otherwise `host-restart` turns into a no-op and a dead tool card (such
      // as `host::restart` itself) stays `Running` forever.
      const affected = new Set<string>(Object.keys(state.runsBySession))
      for (const id of action.sessionIds ?? []) {
        if (id) affected.add(id)
      }
      for (const session of state.sessions) {
        if (hasRunningTool(session) || session.slot?.running) affected.add(session.id)
      }
      if (affected.size === 0) return state
      // The new process knows nothing about those turns, so their slots are
      // void. Settle orphaned `running` tools immediately (a fast wake run can
      // block the subsequent history-page overwrite) AND mark `bodyLoaded: false`
      // so idle/finished transcripts reload the host's authoritative disk copy.
      let next: AppState = {
        ...state,
        runsBySession: {},
        running: false,
        runningSessionId: null,
        runStartedAt: null,
        runPhase: null,
      }
      for (const id of affected) {
        next = updateSession(next, id, (session) => ({
          ...settleRunningTools(session, 'TUI 宿主已重启，这次调用未收到返回结果。'),
          bodyLoaded: false,
        }))
      }
      const endedAt = Date.now()
      const lastRunMetaBySession = { ...state.lastRunMetaBySession }
      for (const id of affected) {
        lastRunMetaBySession[id] = { elapsedMs: null, endedAt }
      }
      return affected.has(state.activeSessionId)
        ? {
            ...next,
            lastRun: {
              sessionId: state.activeSessionId,
              outcome: 'interrupted',
              elapsedMs: null,
            },
            lastRunMetaBySession,
          }
        : {
            ...next,
            lastRunMetaBySession,
          }
    }
    /**
     * The host is gone, not merely disconnected: no process can ever answer
     * these calls. A card that said `Running` when the socket dropped used to
     * stay that way for as long as the app was open — the last `state:run`
     * frame had no counterpart, and no body reload happens without a new host.
     */
    case 'host-lost': {
      const owners = Object.keys(state.runsBySession)
      let next = state
      for (const session of state.sessions) {
        const busy =
          hasRunningTool(session) ||
          Boolean(session.slot?.running) ||
          Boolean(state.runsBySession[session.id])
        if (!busy) continue
        next = updateSession(next, session.id, (current) =>
          settleRunningTools(current, 'TUI 宿主已断开，这次调用没有返回结果。'),
        )
      }
      if (owners.length === 0) return next
      const endedAt = Date.now()
      const lastRunMetaBySession = { ...state.lastRunMetaBySession }
      for (const id of owners) {
        lastRunMetaBySession[id] = { elapsedMs: null, endedAt }
      }
      return {
        ...next,
        runsBySession: {},
        lastRunMetaBySession,
        ...(owners.includes(state.activeSessionId)
          ? {
              running: false,
              runningSessionId: null,
              runStartedAt: null,
              runPhase: null,
              lastRun: {
                sessionId: state.activeSessionId,
                outcome: 'interrupted' as const,
                elapsedMs: null,
              },
            }
          : {}),
      }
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
        let lastRunMetaBySession = state.lastRunMetaBySession
        if (fresh && lastRunMetaBySession && owner in lastRunMetaBySession) {
          lastRunMetaBySession = { ...lastRunMetaBySession }
          delete lastRunMetaBySession[owner]
        }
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
          lastRunMetaBySession,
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
      // A run can end mid-tool (interrupt, host quit). Nothing will ever settle
      // that step, so close it here or the strip would keep it open forever.
      const trail = owner ? state.runTrailBySession[owner] : undefined
      const hasOpen = trail?.some((step) => step.startedAt != null && step.endedAt == null)
      const runTrailBySession =
        !owner || !trail || !hasOpen
          ? state.runTrailBySession
          : {
              ...state.runTrailBySession,
              [owner]: trail.map((step) =>
                step.startedAt != null && step.endedAt == null
                  ? { ...step, endedAt: Date.now() }
                  : step,
              ),
            }
      const hadRun = Boolean(owner && state.runsBySession[owner])
      const endedAt = Date.now()
      const lastRunMetaBySession =
        owner && hadRun && !state.lastRunMetaBySession?.[owner]
          ? {
              ...state.lastRunMetaBySession,
              [owner]: { elapsedMs: fallbackElapsedMs(state, owner, endedAt), endedAt },
            }
          : state.lastRunMetaBySession
      return {
        ...state,
        runsBySession: rest,
        sessions,
        runTrailBySession,
        lastRunMetaBySession,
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
      const last = prev[prev.length - 1]
      // Streaming events repeat a phase many times a second; a step is a
      // CHANGE of what the run is doing, not another tick of the same label.
      // Tool steps dedupe by callId instead: two identical labels back to back
      // are two real calls, and either may have cost the user a minute.
      const replay = action.callId != null && last?.callId === action.callId
      const samePhase =
        action.callId == null && last?.callId == null && last?.label === action.label
      if (replay || samePhase) return state
      return {
        ...state,
        runTrailBySession: {
          ...state.runTrailBySession,
          [action.sessionId]: [
            ...prev,
            {
              id: `t${prev.length + 1}`,
              label: action.label,
              // Only tool steps carry a clock; a phase's time is the model's.
              ...(action.callId != null ? { startedAt: Date.now(), callId: action.callId } : {}),
            },
          ],
        },
      }
    }
    case 'run-trail-settle': {
      const prev = state.runTrailBySession[action.sessionId]
      if (!prev?.length) return state
      // Settle the newest still-open step of this call. A done block can arrive
      // for a card whose run block this client never saw (late join); without a
      // callId the newest open step is still the only candidate — the loop runs
      // one tool at a time.
      let idx = -1
      for (let i = prev.length - 1; i >= 0; i -= 1) {
        const step = prev[i]!
        if (step.endedAt != null) continue
        if (action.callId == null || step.callId === action.callId) {
          idx = i
          break
        }
      }
      if (idx < 0) return state
      const rest = [...prev]
      rest[idx] = {
        ...prev[idx]!,
        endedAt: Date.now(),
        ...(action.durationMs != null ? { durationMs: Math.max(0, action.durationMs) } : {}),
      }
      return {
        ...state,
        runTrailBySession: { ...state.runTrailBySession, [action.sessionId]: rest },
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
        lastRunMetaBySession: {
          ...state.lastRunMetaBySession,
          [action.sessionId]: {
            elapsedMs: action.elapsedMs,
            endedAt: action.endedAt ?? Date.now(),
          },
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
      const endedAt = Date.now()
      const prevMeta = state.lastRunMetaBySession?.[action.sessionId]
      const elapsedMs =
        (same ? prev.elapsedMs : null) ??
        prevMeta?.elapsedMs ??
        fallbackElapsedMs(state, action.sessionId, endedAt)
      return {
        ...state,
        lastRun: {
          sessionId: action.sessionId,
          outcome,
          elapsedMs,
        },
        lastRunMetaBySession: {
          ...state.lastRunMetaBySession,
          [action.sessionId]: {
            elapsedMs,
            endedAt,
          },
        },
      }
    }
    default:
      return state
  }
}
