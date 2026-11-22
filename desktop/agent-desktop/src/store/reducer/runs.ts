// reducer 分族 —— 运行态：宿主重启、流缺口、运行中/阶段、轨迹与收尾结果。
import type { AppState, RunOutcome } from '../../types'
import type { Action } from '../actions'
import { finishThinking, updateSession } from '../session-mutations'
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
      | 'run-timing'
      | 'run-outcome'
  }
>

export function reduceRuns(state: AppState, action: RunsAction): AppState {
  switch (action.type) {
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
        const running = session.messages.some((message) =>
          message.tools.some((tool) => tool.status === 'running'),
        )
        const busy = running || session.slot?.running || Boolean(state.runsBySession[session.id])
        if (!busy) continue
        next = updateSession(next, session.id, (current) => {
          const settled = finishThinking(current)
          return {
            ...settled,
            slot: settled.slot ? { ...settled.slot, running: false } : settled.slot,
            messages: settled.messages.map((message) =>
              message.tools.some((tool) => tool.status === 'running')
                ? {
                    ...message,
                    tools: message.tools.map((tool) =>
                      tool.status === 'running'
                        ? {
                            ...tool,
                            status: 'error' as const,
                            result: 'TUI 宿主已断开，这次调用没有返回结果。',
                          }
                        : tool,
                    ),
                  }
                : message,
            ),
          }
        })
      }
      if (owners.length === 0) return next
      return {
        ...next,
        runsBySession: {},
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
    default:
      return state
  }
}
