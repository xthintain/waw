// reducer 分族 —— 工作表面与度量：slot、工具卡、流式预览、上下文统计。
import type { AppState, ContextStats } from '../../types'
import type { Action } from '../actions'
import {
  ensureAssistant,
  finishThinking,
  patchAssistant,
  settleRunningTools,
  updateSession,
} from '../session-mutations'
import { appendTool, ensureToolSegment } from '../../lib/message-segments'
import { noteSurface, surfaceOfTool } from '../surfaces'
import { withUsage } from '../state'

type SurfacesAction = Extract<
  Action,
  {
    type:
      | 'slot'
      | 'settle-slot'
      | 'stream'
      | 'tool'
      | 'usage-metrics'
      | 'context-stats'
      | 'tool-done'
      | 'tool-result'
      | 'active-surface'
  }
>

export function reduceSurfaces(state: AppState, action: SurfacesAction): AppState {
  switch (action.type) {
    case 'slot':
      return updateSession(state, action.sessionId, (session) => ({
        ...session,
        slot: action.slot,
      }))
    case 'settle-slot':
      return updateSession(state, action.sessionId, (session) =>
        settleRunningTools(session, action.reason ?? '运行已结束，这次调用未记录返回结果。'),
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
          const withTool = ensureAssistant(finishThinking(session), (message) =>
            appendTool({ ...message, tools: [...message.tools, action.tool] }, action.tool.id),
          )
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
    case 'usage-metrics': {
      // Routed by the run's own session, not by what is on screen. Once
      // authoritative `context_stats` exists for this session, keep its
      // calibrated `ctxUsed` intact so raw metrics frames cannot fight it.
      const hasAuthStats = Boolean(state.contextBySession[action.sessionId])
      return withUsage(state, action.sessionId, (usage) => ({
        ...usage,
        ctxUsed: hasAuthStats ? usage.ctxUsed : (action.ctxUsed ?? usage.ctxUsed),
        ctxCap: action.ctxCap ?? usage.ctxCap,
      }))
    }
    case 'context-stats': {
      const prev = state.contextBySession[action.sessionId]
      // Reject stale out-of-order frames when both carry a monotonic sequence number.
      if (prev?.seq != null && action.stats.seq != null && action.stats.seq < prev.seq) {
        return state
      }
      const now = Date.now()
      const lastCompact =
        action.stats.phase === 'done' &&
        typeof action.stats.beforeTokens === 'number' &&
        action.stats.beforeTokens > 0
          ? {
              seq: action.stats.seq ?? (prev?.seq ?? 0) + 1,
              beforeTokens: action.stats.beforeTokens,
              afterTokens: action.stats.usedTokens,
              savedTokens:
                action.stats.savedTokens ??
                Math.max(0, action.stats.beforeTokens - action.stats.usedTokens),
              ...(action.stats.reason ? { reason: action.stats.reason } : {}),
              at: now,
            }
          : action.stats.blocking
            ? undefined
            : prev?.lastCompact
      const stats: ContextStats = {
        ...action.stats,
        ...(lastCompact ? { lastCompact } : {}),
        updatedAt: now,
      }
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
            ? patchAssistant(session, (message) =>
                ensureToolSegment(
                  {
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
                  },
                  action.id,
                ),
              )
            : ensureAssistant(session, (message) =>
                appendTool(
                  {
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
                        ...(action.durationMs !== undefined
                          ? { durationMs: action.durationMs }
                          : {}),
                        ...(action.diff ? { diff: action.diff } : {}),
                        ...(action.diffTruncated ? { diffTruncated: true } : {}),
                        ...(action.taskId ? { taskId: action.taskId } : {}),
                      },
                    ],
                  },
                  action.id,
                ),
              )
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
