import type { Dispatch } from 'react'
import type { Action } from '../store'
import type { TuiAgentEvent, TuiStreamBlock } from './tui-types'
import { setPendingHitl, clearPendingHitl } from './hitl-store'
import { detectPluginSlash } from '../plugin/backend/boot'

let toolSeq = 0

/**
 * requestId → sessionId, mirroring the web agent's live-run registry. The host
 * already stamps events, but binding the run once means an event that only
 * carries requestId still lands in the right conversation.
 */
const requestToSession = new Map<string, string>()

export function resetTuiRequestBindings(): void {
  requestToSession.clear()
}

function toolId(name: string): string {
  toolSeq += 1
  return `tui-tool-${name}-${toolSeq}`
}

/** Reset between tests. */
export function resetTuiFeedMapSeq(): void {
  toolSeq = 0
}

export type PendingTool = { id: string; name: string }

/** TUI open labels → 对齐 web 的阶段文案 */
function phaseLabel(raw: string | undefined, fallback: string): string {
  const s = (raw ?? '').trim().toLowerCase()
  if (!s || s === 'agent' || s === 'run' || s === 'assistant') return fallback
  if (s === 'think' || s === 'thinking' || s === 'reason') return '思考中'
  if (s === 'tool' || s === 'tools') return '调用工具'
  return raw!.trim()
}

export type TuiFeedCtx = {
  /** The session the user is looking at right now. */
  sessionId: string
  /** In-flight tools for the active session (tests and single-session callers). */
  pendingTools: PendingTool[]
  /**
   * Per-session in-flight tools. A run keeps emitting after the user switches
   * conversations; pairing run→done must happen inside the run's own session,
   * never against whatever session happens to be active.
   */
  pendingBySession?: Map<string, PendingTool[]>
}

function pendingFor(ctx: TuiFeedCtx, sessionId: string): PendingTool[] {
  if (sessionId === ctx.sessionId || !ctx.pendingBySession) return ctx.pendingTools
  let list = ctx.pendingBySession.get(sessionId)
  if (!list) {
    list = []
    ctx.pendingBySession.set(sessionId, list)
  }
  return list
}

function isActive(ctx: TuiFeedCtx, sessionId: string): boolean {
  return sessionId === ctx.sessionId
}

/** Map TUI AgentEvent → desktop store actions (+ HITL store). 尽量对齐 web 的块语义。 */
export function dispatchTuiAgentEvent(
  event: TuiAgentEvent,
  dispatch: Dispatch<Action>,
  ctx: TuiFeedCtx,
): void {
  // Bind at the first scoped event of a run (normally `state:run`), exactly
  // like the web agent's request→session binding, then resolve in that order.
  if (event.requestId && event.sessionId && event.sessionId !== 'new') {
    requestToSession.set(event.requestId, event.sessionId)
  }
  const bound = event.requestId ? requestToSession.get(event.requestId) : undefined
  const sid = event.sessionId ?? bound ?? ctx.sessionId
  switch (event.type) {
    case 'state': {
      if (event.state === 'run') {
        dispatch({ type: 'running', running: true, sessionId: sid })
        if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '生成中' })
      } else if (event.state === 'done' || event.state === 'idle' || event.state === 'err') {
        dispatch({ type: 'thinking-finish', sessionId: sid })
        dispatch({ type: 'running', running: false })
        dispatch({ type: 'settle-slot', sessionId: sid })
        if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: null })
        pendingFor(ctx, sid).length = 0
        if (event.state === 'err') {
          dispatch({
            type: 'assistant-text-append',
            sessionId: sid,
            text: '\n\n（运行出错）',
          })
        }
        if (event.requestId) requestToSession.delete(event.requestId)
      }
      return
    }
    case 'block': {
      applyBlock(event.block, sid, dispatch, ctx)
      return
    }
    case 'hitl': {
      setPendingHitl({ id: event.id, prompt: event.prompt, suggest: event.suggest })
      if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '等待确认' })
      return
    }
    case 'hitlDone': {
      clearPendingHitl(event.id)
      return
    }
    case 'metrics': {
      // The host has one run; its usage belongs to THAT session.
      if (!isActive(ctx, sid)) return
      const ctxUsed = typeof event.metrics.ctxUsed === 'number' ? event.metrics.ctxUsed : undefined
      const ctxCap = typeof event.metrics.ctxCap === 'number' ? event.metrics.ctxCap : undefined
      if (ctxUsed == null && ctxCap == null) return
      dispatch({ type: 'usage-metrics', ctxUsed, ctxCap })
      return
    }
    case 'context_stats': {
      dispatch({
        type: 'context-stats',
        sessionId: sid,
        stats: {
          usedTokens: event.usedTokens,
          limitTokens: event.limitTokens,
          thresholdTokens: event.thresholdTokens,
          compressed: event.compressed,
          compressing: event.compressing,
          enabled: event.enabled,
        },
      })
      return
    }
    default:
      return
  }
}

function findPendingIndex(pending: PendingTool[], name: string): number {
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.name === name) return i
  }
  return -1
}

function applyBlock(
  block: TuiStreamBlock,
  sid: string,
  dispatch: Dispatch<Action>,
  ctx: TuiFeedCtx,
): void {
  const active = isActive(ctx, sid)
  switch (block.kind) {
    case 'open': {
      if (active) dispatch({ type: 'run-phase', phase: phaseLabel(block.label, '生成中') })
      return
    }
    case 'close': {
      dispatch({ type: 'thinking-finish', sessionId: sid })
      return
    }
    case 'text': {
      dispatch({ type: 'thinking-finish', sessionId: sid })
      dispatch({
        type: 'assistant-text-append',
        sessionId: sid,
        text: block.text,
      })
      if (active) dispatch({ type: 'run-phase', phase: '回复中' })
      return
    }
    case 'thinking': {
      dispatch({
        type: 'thinking-append',
        sessionId: sid,
        text: block.text ?? '',
      })
      if (active) dispatch({ type: 'run-phase', phase: '思考中' })
      return
    }
    case 'meta': {
      dispatch({ type: 'thinking-finish', sessionId: sid })
      // Compaction notes are typed by the host; the regex stays as a fallback
      // for sessions/hosts that predate `metaKind`.
      if (!block.err && (block.metaKind === 'compaction' || /已压缩/.test(block.text))) {
        dispatch({
          type: 'assistant-compact-note',
          sessionId: sid,
          text: block.text,
        })
        return
      }
      dispatch({
        type: 'assistant-text-append',
        sessionId: sid,
        text: `\n（${block.err ? '错误' : '提示'}）${block.text}\n`,
      })
      return
    }
    case 'tool': {
      dispatch({ type: 'thinking-finish', sessionId: sid })
      if (block.name === 'slash::scan') void detectPluginSlash()
      const failed = block.status === 'err'
      if (active) {
        dispatch({
          type: 'run-phase',
          phase:
            block.status === 'run'
              ? `工具 · ${block.name}`
              : failed
                ? `失败 · ${block.name}`
                : `完成 · ${block.name}`,
        })
      }
      const description = block.intent || (failed ? block.output || '工具调用失败' : '')
      const pendingTools = pendingFor(ctx, sid)

      if (block.status === 'run') {
        const id = toolId(block.name)
        pendingTools.push({ id, name: block.name })
        dispatch({
          type: 'tool',
          sessionId: sid,
          tool: {
            id,
            name: block.name,
            description,
            status: 'running',
            args: block.note || '',
            result: '',
            surface: 'console',
          },
        })
        return
      }

      // done / err: complete matching in-flight card, else open a new completed card.
      // Kernel historically emitted only done/err (no run) — each must become its own
      // ToolCard. Using a single lastToolId would overwrite every later tool into one row.
      const finished: 'done' | 'error' = failed ? 'error' : 'done'
      const idx = findPendingIndex(pendingTools, block.name)
      if (idx >= 0) {
        const [pending] = pendingTools.splice(idx, 1)
        dispatch({
          type: 'tool-result',
          sessionId: sid,
          id: pending!.id,
          result: block.output?.slice(0, 4000) || '',
          status: finished,
          description: description || undefined,
          args: block.note || undefined,
        })
        return
      }

      dispatch({
        type: 'tool',
        sessionId: sid,
        tool: {
          id: toolId(block.name),
          name: block.name,
          description,
          status: finished,
          args: block.note || '',
          result: block.output?.slice(0, 4000) || '',
          surface: 'console',
        },
      })
      return
    }
    case 'user':
    default:
      return
  }
}
