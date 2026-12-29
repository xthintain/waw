import type { Dispatch } from 'react'
import type { DesignTree, SessionGoal, SessionPlan } from '@waw/shared-types'
import type { Action } from '../store/actions'
import type { TuiAgentEvent, TuiStreamBlock } from './tui-types'
import type { PendingTool, TuiFeedCtx } from './feed-types'
import { isSwitchNote } from './meta-notes'
import { clearPendingHitl, setPendingHitl } from './hitl-store'
import { appendStreamText, appendStreamThinking, takeStream } from './stream-store'
import { estimateTokens } from '../lib/token-estimate'
import { parseEditNote } from '../lib/file-edits'
import { isCompactionMetaBlock } from '../lib/compaction-card'
import { normalizeNotice } from '../lib/notice-state'
import {
  noticeFromErrorEvent,
  noticeFromInterruptEvent,
  noticeFromLegacyMeta,
} from '../lib/notice-parse'
import { stepFromPhase, stepFromTool } from '../lib/run-steps'
import { notifyPluginsUpdated, notifyTreeChanged } from './host-events'
import { applyWorkflowRunUpdate } from './workflow-run-store'
import { clearWorkflowRunCards, requestWorkflowRunsRefresh } from './workflow-run-cards'
import { applyTaskUpdate, markTasksLostOnRestart } from './task-store'
import { applyReportUpdate } from './report-store'
import { applySuggestion, clearAllSuggestions } from './suggest-store'
import {
  applyParallelChildBlock,
  applyParallelMerged,
  applyParallelRemoved,
  applyParallelTask,
  isParallelChild,
} from './parallel-store'
import { syncGoalFromServer } from '../slash/goal-store'
import { syncPlanFromServer } from '../slash/plan-store'
import { syncDesignTreeFromServer } from './design-tree-store'
import { detectPluginSlash } from '../plugin/backend/boot'

let toolSeq = 0

/**
 * requestId → sessionId, mirroring the web agent's live-run registry. The host
 * already stamps events, but binding the run once means an event that only
 * carries requestId still lands in the right conversation.
 */
const requestToSession = new Map<string, string>()
/** Legacy text retries merge consecutively per session, same as history replay. */
const legacyRetryKeys = new Map<string, string>()

export function resetTuiRequestBindings(): void {
  requestToSession.clear()
  legacyRetryKeys.clear()
}

/** The patch fields of a tool block: only the apply-patch family carries any. */
function diffFields(block: Extract<TuiStreamBlock, { kind: 'tool' }>): {
  diff?: string
  diffTruncated?: boolean
} {
  return {
    ...(block.diff ? { diff: block.diff } : {}),
    ...(block.diffTruncated ? { diffTruncated: true } : {}),
  }
}

function toolId(name: string): string {
  toolSeq += 1
  return `tui-tool-${name}-${toolSeq}`
}

/** Reset between tests. */
export function resetTuiFeedMapSeq(): void {
  toolSeq = 0
}

/** Feed 纯类型移到了 ./feed-types（解环）；这里保留原导出面。 */
export type { PendingTool, TuiFeedCtx } from './feed-types'

/** TUI open labels → 对齐 web 的阶段文案 */
function phaseLabel(raw: string | undefined, fallback: string): string {
  const s = (raw ?? '').trim().toLowerCase()
  if (!s || s === 'agent' || s === 'run' || s === 'assistant') return fallback
  if (s === 'think' || s === 'thinking' || s === 'reason') return '思考中'
  if (s === 'tool' || s === 'tools') return '调用工具'
  return raw!.trim()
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

/**
 * Append a status-strip step for the conversation the event belongs to.
 *
 * Deliberately NOT gated on `isActive`: the trail is a record of the run, and a
 * run started from another window, a queued message or a switch away mid-turn
 * must still leave its history behind. Only the live phase word (`run-phase`)
 * is per-screen, because it drives this chat's own display.
 */
function pushTrail(
  sid: string,
  dispatch: Dispatch<Action>,
  label: string | null,
  callId?: string,
): void {
  if (!label) return
  dispatch({ type: 'run-trail-push', sessionId: sid, label, ...(callId ? { callId } : {}) })
}

/**
 * Close the step a finished tool block opened.
 *
 * The kernel's `durationMs` is authoritative: it is the executor's own measured
 * window, and a replayed transcript delivers run+done in one tick, so the
 * client-side clock would otherwise report every old call as a few milliseconds.
 */
function settleTrail(
  sid: string,
  dispatch: Dispatch<Action>,
  block: Extract<TuiStreamBlock, { kind: 'tool' }>,
): void {
  dispatch({
    type: 'run-trail-settle',
    sessionId: sid,
    ...(block.callId ? { callId: block.callId } : {}),
    ...(typeof block.durationMs === 'number' ? { durationMs: block.durationMs } : {}),
  })
}

/**
 * Commit buffered streaming content into the reducer as ONE action.
 *
 * Text/thinking deltas accumulate in the stream store (outside `AppState`), so
 * they land on the message only at boundaries — a tool card, a meta note, the
 * run settling — where the message content genuinely changes. Must run before
 * the boundary's own dispatches so the text lands above the tool card.
 */
function commitStream(sid: string, dispatch: Dispatch<Action>): void {
  const pending = takeStream(sid)
  if (!pending) return
  const chars =
    pending.text.length + pending.thinking.reduce((sum, part) => sum + part.text.length, 0)
  const tokens =
    estimateTokens(pending.text) +
    pending.thinking.reduce((sum, part) => sum + estimateTokens(part.text), 0)
  dispatch({
    type: 'assistant-stream-commit',
    sessionId: sid,
    text: pending.text,
    thinking: pending.thinking,
    chars,
    tokens,
    activeMs: pending.activeMs,
  })
}

/**
 * Settle a run: close the thinking block, drop the live indicator, retire the
 * slot and the request binding.
 *
 * Both halves of the contract call this — `state: done|idle|err` from the kernel
 * and the terminal lifecycle events (`run_ended` / `error` / `interrupted`) —
 * because a disconnect can lose either one. The web agent's `run_ended` handler
 * does the same double duty for the same reason.
 */
function finishRun(
  sid: string,
  requestId: string | undefined,
  dispatch: Dispatch<Action>,
  ctx: TuiFeedCtx,
): void {
  // A run that ends mid-sentence still owns its last words.
  commitStream(sid, dispatch)
  dispatch({ type: 'thinking-finish', sessionId: sid })
  // Settle THIS conversation only: another chat may still be running.
  dispatch({ type: 'running', running: false, sessionId: sid })
  dispatch({ type: 'settle-slot', sessionId: sid })
  dispatch({ type: 'run-phase', phase: null, sessionId: sid })
  pendingFor(ctx, sid).length = 0
  if (requestId) requestToSession.delete(requestId)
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
  // Handled before the child gate: a restart is host-global, and viewing a
  // child must not swallow the fact that its process is gone.
  if (event.type === 'host_restarted') {
    // The question was parked on the dead process; it can never be answered.
    clearPendingHitl()
    // The connect snapshot of the new host refills only what it still has.
    clearAllSuggestions()
    // Runs live in the old process's memory; the new host has none of them.
    clearWorkflowRunCards()
    // Background tasks from the old process cannot still be running.
    markTasksLostOnRestart()
    // Drop stale in-flight tool pairings and request→session bindings from the
    // dead process so they cannot collide with the replacement host's calls.
    ctx.pendingTools.length = 0
    ctx.pendingBySession?.clear()
    requestToSession.clear()
    legacyRetryKeys.clear()
    const disconnected = ctx.takeDisconnectedRunSessions?.() ?? []
    dispatch(
      disconnected.length > 0
        ? { type: 'host-restart', sessionIds: disconnected }
        : { type: 'host-restart' },
    )
    return
  }
  if (event.type === 'stream_gap') {
    // The ring dropped frames between our cursor and the replay, so what is on
    // screen may be missing whole blocks. Reloading an idle conversation is
    // safe; a live run's in-memory tail is newer than its saved body, so
    // replacing it now would lose more than the gap did. A live session stays
    // as it is and reconciles on its next load.
    dispatch({ type: 'stream-gap' })
    return
  }
  // A child's stream never enters the main transcript. Its blocks feed the
  // drawer; its run state is already carried by `parallel_updated`, so the
  // reducer's per-session run slots must not learn the child id at all.
  if (isParallelChild(sid)) {
    switch (event.type) {
      case 'block':
        applyParallelChildBlock(sid, event.block)
        return
      case 'error':
        return
      default:
        return
    }
  }
  switch (event.type) {
    case 'state': {
      if (event.state === 'run') {
        // A fresh run must not inherit a dead run's uncommitted words (a host
        // restart can lose the events that would have committed them).
        takeStream(sid)
        dispatch({ type: 'running', running: true, sessionId: sid })
        if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '生成中' })
      } else if (event.state === 'done' || event.state === 'idle' || event.state === 'err') {
        finishRun(sid, event.requestId, dispatch, ctx)
      }
      return
    }
    case 'run_started': {
      // The host says when the run actually began. Honouring it keeps a
      // reconnect's elapsed display honest instead of restarting the clock.
      //
      // Deliberately does NOT clear the suggestions slot here: a client that
      // connects with a fresh cursor replays the ring from the start, so an
      // OLD run_started arrives after the connect snapshot and would wipe the
      // options the snapshot just restored. The host's own `suggestions:null`
      // (emitted at the real run start) is the authority.
      takeStream(sid)
      const startedAt = Date.parse(event.startedAt)
      dispatch({
        type: 'running',
        running: true,
        sessionId: sid,
        ...(Number.isFinite(startedAt) ? { startedAt } : {}),
      })
      if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '生成中' })
      return
    }
    case 'run_timing': {
      const parsedEnd = event.endedAt ? Date.parse(event.endedAt) : NaN
      dispatch({
        type: 'run-timing',
        sessionId: sid,
        elapsedMs: event.elapsedMs,
        ...(Number.isFinite(parsedEnd) && parsedEnd > 0 ? { endedAt: parsedEnd } : {}),
      })
      return
    }
    case 'run_ended': {
      dispatch({ type: 'run-outcome', sessionId: sid, outcome: event.outcome })
      finishRun(sid, event.requestId, dispatch, ctx)
      return
    }
    case 'interrupted': {
      commitStream(sid, dispatch)
      dispatch({
        type: 'notice-upsert',
        sessionId: sid,
        notice: noticeFromInterruptEvent(event.reason),
      })
      dispatch({ type: 'run-outcome', sessionId: sid, outcome: 'interrupted' })
      finishRun(sid, event.requestId, dispatch, ctx)
      return
    }
    case 'error': {
      commitStream(sid, dispatch)
      dispatch({
        type: 'notice-upsert',
        sessionId: sid,
        notice: noticeFromErrorEvent(event.message),
      })
      dispatch({ type: 'run-outcome', sessionId: sid, outcome: 'error' })
      finishRun(sid, event.requestId, dispatch, ctx)
      return
    }
    case 'queued': {
      // Accepted into the run's action queue; the composer already echoed it.
      return
    }
    case 'hitl_resolved': {
      // Another viewer (or the host itself) answered: close the same dialog.
      clearPendingHitl(event.id)
      return
    }
    case 'goal_updated': {
      syncGoalFromServer(sid, event.goal as SessionGoal | null)
      return
    }
    case 'plan_updated': {
      syncPlanFromServer(sid, event.plan as SessionPlan | null)
      return
    }
    case 'design_tree_updated': {
      // Conversation state like the plan: applied for its own session even
      // while another one is on screen. The first tree of a conversation
      // reveals the pane it lives in; `report-open` is the generic "show the
      // side pane for this session" action and still respects a pane the user
      // closed.
      const tree = event.tree as DesignTree | null
      if (sid && tree) dispatch({ type: 'report-open', sessionId: sid })
      syncDesignTreeFromServer(sid, tree)
      return
    }
    case 'report_updated': {
      // Not a transcript event and not gated by `isActive`: a report belongs to
      // its own session and keeps updating while the user reads another one.
      // The first block of a conversation reveals the pane it lives in — a
      // progress surface nobody knows to open is the same as no progress.
      // A live block carries its conversation; the connect snapshot names it
      // at the frame level only (the block is stored per file). Normalise once
      // so the store and the reveal always agree on whose block this is.
      const reportSessionId = event.report.sessionId || sid
      if (reportSessionId) {
        dispatch({ type: 'report-open', sessionId: reportSessionId })
      }
      applyReportUpdate(
        reportSessionId ? { ...event.report, sessionId: reportSessionId } : event.report,
      )
      return
    }
    case 'suggestions': {
      // Same rule as a report: the slot belongs to its conversation, so it is
      // applied even while another one is on screen.
      applySuggestion(sid, event.suggestion)
      return
    }
    case 'goal_iteration': {
      // The pursuit loop continues inside the same requestId; the assistant
      // bubble stays streaming, exactly as on the web agent.
      return
    }
    case 'tree_changed': {
      // A tool wrote the timeline (snapshot, checkout, merge, Git import).
      // The workbench owns the refetch; no dispatch state is involved.
      notifyTreeChanged({
        root: event.root,
        ...(event.nodeId ? { nodeId: event.nodeId } : {}),
        reason: event.reason,
      })
      return
    }
    case 'plugins_updated': {
      // The host roster moved in another window: refresh what this shell reads
      // (status panels re-fetch on the version bump; slash exports re-scan).
      notifyPluginsUpdated()
      void detectPluginSlash()
      return
    }
    case 'workflow_run_updated': {
      applyWorkflowRunUpdate(event.runId, event.status)
      // The frame carries only the status; the card's `done/total` and current
      // node come from the run record, so re-read it (coalesced — a fan-out
      // emits one frame per node).
      requestWorkflowRunsRefresh(sid)
      return
    }
    case 'task_notice': {
      // The host injected the text as model input; no local echo exists for it.
      // One message, verbatim — `Transcript` draws it as a task card.
      if (sid) {
        dispatch({ type: 'user-notice', sessionId: sid, id: crypto.randomUUID(), text: event.text })
      }
      return
    }
    case 'task_updated': {
      // Not a transcript event: the row lives in its own store and the tool
      // card looks itself up by `taskId`. No `isActive` gate — a task keeps
      // changing while the user reads another conversation, and coming back
      // must show its real state rather than the one it had when they left.
      applyTaskUpdate(event.task)
      return
    }
    case 'parallel_started':
    case 'parallel_updated': {
      applyParallelTask(event.task)
      return
    }
    case 'parallel_merged': {
      // The inline card is drawn from the store; the parent transcript's
      // persisted `parallel` block is a record for reloads, not a second card.
      applyParallelMerged(event.parentId, event.childId)
      return
    }
    case 'parallel_removed': {
      applyParallelRemoved(event.childId)
      return
    }
    case 'block': {
      applyBlock(event.block, sid, dispatch, ctx)
      return
    }
    case 'hitl': {
      // The run parks with the buffer's turn content on screen.
      commitStream(sid, dispatch)
      setPendingHitl({
        id: event.id,
        prompt: event.prompt,
        suggest: event.suggest,
        ...(event.kind ? { kind: event.kind } : {}),
        ...(event.shell ? { shell: event.shell } : {}),
        ...(event.options?.length ? { options: event.options } : {}),
        // Which conversation asked: the host routes the answer by this id.
        ...(sid ? { sessionId: sid } : {}),
        ...(event.present ? { present: event.present } : {}),
      })
      if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '等待确认' })
      pushTrail(sid, dispatch, stepFromPhase('等待确认'))
      return
    }
    case 'hitlDone': {
      clearPendingHitl(event.id)
      return
    }
    case 'metrics': {
      // The host has one run; its usage belongs to THAT session. No `isActive`
      // gate: a background run keeps filling its own meter while the user reads
      // another conversation, and switching back must show its real numbers.
      const ctxUsed = typeof event.metrics.ctxUsed === 'number' ? event.metrics.ctxUsed : undefined
      const ctxCap = typeof event.metrics.ctxCap === 'number' ? event.metrics.ctxCap : undefined
      if (ctxUsed == null && ctxCap == null) return
      dispatch({ type: 'usage-metrics', sessionId: sid, ctxUsed, ctxCap })
      return
    }
    case 'context_stats': {
      // A provider count is only usable as "how full is the window" when it is
      // in the same league as the host's estimate. Gateways that report the
      // uncached delta answer a 224k prompt with "2.4k"; following that made
      // the chip collapse and rebound every round. Same rule as the host.
      const estimated = event.estimatedTokens
      if (
        event.measured &&
        typeof estimated === 'number' &&
        estimated > 0 &&
        event.usedTokens < estimated * 0.5
      ) {
        return
      }
      dispatch({
        type: 'context-stats',
        sessionId: sid,
        stats: {
          ...(typeof event.seq === 'number' ? { seq: event.seq } : {}),
          usedTokens: event.usedTokens,
          limitTokens: event.limitTokens,
          thresholdTokens: event.thresholdTokens,
          compressed: event.compressed,
          compressing: event.compressing,
          ...(event.blocking !== undefined ? { blocking: event.blocking } : {}),
          ...(event.phase ? { phase: event.phase } : {}),
          ...(typeof event.beforeTokens === 'number' ? { beforeTokens: event.beforeTokens } : {}),
          ...(typeof event.savedTokens === 'number' ? { savedTokens: event.savedTokens } : {}),
          ...(event.reason ? { reason: event.reason } : {}),
          enabled: event.enabled,
          ...(event.measured ? { measured: true } : {}),
          ...(typeof event.promptTokens === 'number' ? { promptTokens: event.promptTokens } : {}),
          ...(typeof event.toolTokens === 'number' ? { toolTokens: event.toolTokens } : {}),
          ...(typeof event.historyTokens === 'number'
            ? { historyTokens: event.historyTokens }
            : {}),
        },
      })
      const isBlocking = Boolean(
        event.blocking || event.compressing || event.phase === 'compacting',
      )
      if (isBlocking) {
        if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '压缩上下文中' })
        pushTrail(sid, dispatch, stepFromPhase('正在压缩上下文'))
      } else if (event.phase === 'done') {
        pushTrail(sid, dispatch, stepFromPhase('上下文压缩完成'))
        if (isActive(ctx, sid)) dispatch({ type: 'run-phase', phase: '生成中' })
      }
      return
    }
    case 'session_updated': {
      dispatch({ type: 'rename-session', id: sid, title: event.title })
      return
    }
    default:
      return
  }
}

/**
 * Which in-flight card a finished block belongs to.
 *
 * Two calls to the same tool can overlap (parallel fan-out, or a retried name),
 * and pairing by name then closes the wrong card and leaves one spinner forever.
 * `callId` is emitted on both the run and the done block, so it is the primary
 * key; the name stays as the fallback for older kernels.
 */
function findPendingIndex(pending: PendingTool[], name: string, callId?: string): number {
  if (callId) {
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      if (pending[i]!.callId === callId) return i
    }
  }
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
      const phase = phaseLabel(block.label, '生成中')
      if (active) dispatch({ type: 'run-phase', phase })
      pushTrail(sid, dispatch, stepFromPhase(phase))
      return
    }
    case 'close': {
      commitStream(sid, dispatch)
      dispatch({ type: 'thinking-finish', sessionId: sid })
      return
    }
    case 'text': {
      // Deltas live in the stream store; the reducer sees them at the next
      // boundary. Only the streaming card subscribes to the buffer.
      appendStreamText(sid, block.text)
      if (active) dispatch({ type: 'run-phase', phase: '回复中' })
      return
    }
    case 'thinking': {
      appendStreamThinking(sid, block.text ?? '')
      if (active) dispatch({ type: 'run-phase', phase: '思考中' })
      pushTrail(sid, dispatch, stepFromPhase('思考中'))
      return
    }
    case 'meta': {
      commitStream(sid, dispatch)
      dispatch({ type: 'thinking-finish', sessionId: sid })
      // The edit tally is a card, not a plain prose line. Structured `files`
      // is the host's own row list; the text fallback covers a transcript
      // replayed from before the host sent the rows.
      const changes = block.err
        ? null
        : ((block.files?.length ? block.files : parseEditNote(block.text)) ?? null)
      if (changes?.length) {
        dispatch({ type: 'file-edits', sessionId: sid, files: changes })
        return
      }
      // Structured notices win before compaction: the 90% hard-limit warning
      // still carries a legacy compaction-ish text.
      if (block.metaKind === 'notice' && block.notice) {
        dispatch({
          type: 'notice-upsert',
          sessionId: sid,
          notice: normalizeNotice(block.notice),
        })
        return
      }
      // Compaction events are rendered as a dedicated CompactionCard UI, never
      // as a plain prose line.
      if (isCompactionMetaBlock(block)) {
        dispatch({
          type: 'assistant-compact-note',
          sessionId: sid,
          text: block.text,
          ...(block.compaction ? { compaction: block.compaction } : {}),
        })
        return
      }
      // Model/reasoning switches are routine bookkeeping: the pickers already
      // show the new target, and spelling them out in the assistant bubble
      // repeated on every switch. Real meta (errors, degraded modules, plugin
      // failures) still surfaces as a structured notice.
      if (!block.err && isSwitchNote(block.text)) return
      const legacy = noticeFromLegacyMeta(block.text, block.err)
      if (legacy) {
        let notice = legacy
        if (legacy.kind === 'llm-retry') {
          const previous = legacyRetryKeys.get(sid)
          if (previous) notice = { ...legacy, key: previous }
          else legacyRetryKeys.set(sid, legacy.key)
        } else if (legacy.kind !== 'llm-retry-recovered' && legacy.kind !== 'llm-retry-failed') {
          legacyRetryKeys.delete(sid)
        }
        dispatch({ type: 'notice-upsert', sessionId: sid, notice })
      }
      return
    }
    case 'tool': {
      commitStream(sid, dispatch)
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
      if (block.status === 'run') {
        pushTrail(sid, dispatch, stepFromTool(block.name, block.intent), block.callId)
      } else {
        // The finished block closes the step its run block opened; its own
        // `durationMs` is the truth about how long the call took.
        settleTrail(sid, dispatch, block)
      }
      const description = block.intent || (failed ? block.output || '工具调用失败' : '')
      const pendingTools = pendingFor(ctx, sid)
      // The kernel stamps the round's reasoning onto the block: the block is
      // the only carrier on this transport, exactly as with `hooks`.
      const beat = block.thinking
        ? {
            thinking: block.thinking,
            ...(block.thinkingMs !== undefined ? { thinkingMs: block.thinkingMs } : {}),
          }
        : {}
      // A detached call keeps the same card: the run block already says which
      // task it became, and the finished block repeats it.
      const taskField = block.taskId ? { taskId: block.taskId } : {}

      if (block.status === 'run') {
        const id = toolId(block.name)
        pendingTools.push({
          id,
          name: block.name,
          ...(block.callId ? { callId: block.callId } : {}),
        })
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
            startedAt: Date.now(),
            ...diffFields(block),
            ...(beat ?? {}),
            ...taskField,
          },
        })
        return
      }

      // done / err: complete matching in-flight card, else open a new completed card.
      // Kernel historically emitted only done/err (no run) — each must become its own
      // ToolCard. Using a single lastToolId would overwrite every later tool into one row.
      const finished: 'done' | 'error' = failed ? 'error' : 'done'
      const idx = findPendingIndex(pendingTools, block.name, block.callId)
      if (idx >= 0) {
        const [pending] = pendingTools.splice(idx, 1)
        dispatch({
          type: 'tool-result',
          sessionId: sid,
          id: pending!.id,
          // The run card may not exist in the store (the caller joined late and
          // its first event was this result). The name lets the reducer open a
          // finished card instead of silently dropping the call.
          name: block.name,
          result: block.output?.slice(0, 4000) || '',
          status: finished,
          description: description || undefined,
          args: block.note || undefined,
          ...diffFields(block),
          ...(block.hooks?.length ? { hooks: block.hooks } : {}),
          ...(block.durationMs !== undefined ? { durationMs: block.durationMs } : {}),
          ...taskField,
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
          ...diffFields(block),
          ...(block.hooks?.length ? { hooks: block.hooks } : {}),
          ...(block.durationMs !== undefined ? { durationMs: block.durationMs } : {}),
          ...(beat ?? {}),
          ...taskField,
        },
      })
      return
    }
    case 'user':
    default:
      return
  }
}
