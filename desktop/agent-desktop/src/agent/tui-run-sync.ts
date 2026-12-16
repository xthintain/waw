/**
 * Reconcile a client that just (re)joined with the turn the host really holds.
 *
 * An event stream only reports CHANGES. A page reload, a dropped stream or a
 * restarted webview therefore learns nothing about a run that is still in
 * flight — or parked on a question — and keeps drawing whatever its transcript
 * says. That is why the web agent answers a client's `sync` with `activeRun`:
 * the stream tells you what happened, a sync tells you what IS.
 *
 * `/resume` and `/run-state` are that answer here. This module turns it into
 * the same actions the stream would have produced, so the two paths cannot
 * disagree about what "Running" means.
 */
import type { Dispatch } from 'react'
import type { Action } from '../store/actions'
import type { TuiSessionRunState } from './tui-types'
import type { TuiFeedCtx } from './feed-types'
import { dispatchTuiAgentEvent } from './tui-feed-map'

/**
 * Apply the host's view of a conversation's run.
 *
 * `reask` says the conversation is adopted by the host (the `/resume` path), so
 * an answer to a re-asked question has somewhere to land. The connect-time sync
 * passes false: its question is re-opened by the body load that follows, and a
 * dialog whose answer the host would drop is worse than one shown a moment
 * later.
 */
export function applyHostRunState(
  run: TuiSessionRunState | null,
  sessionId: string,
  dispatch: Dispatch<Action>,
  ctx: TuiFeedCtx,
  opts: { reask: boolean },
): void {
  if (run?.live) {
    // The host is working on it: a parked question counts, because the run loop
    // is waiting on the answer. Nothing here starts or stops anything.
    dispatch({ type: 'running', running: true, sessionId })
    const phase = run.status === 'awaiting_hitl' ? '等待确认' : '生成中'
    dispatch({ type: 'run-phase', phase, sessionId })
  } else {
    // No run is executing in the host. A transcript that still says Running is
    // describing a turn that ended with an earlier process; settle any
    // lingering `running` tool cards and clear the run slot so UI and host
    // agree immediately even if a body reload has not run yet.
    dispatch({ type: 'running', running: false, sessionId })
    dispatch({
      type: 'settle-slot',
      sessionId,
      reason: 'TUI 宿主当前没有运行中的任务，这次调用未记录返回结果。',
    })
    dispatch({ type: 'run-phase', phase: null, sessionId })
    ctx.pendingTools.length = 0
    ctx.pendingBySession?.delete(sessionId)
  }

  // A QUESTION OUTRANKS THE STATUS WORD — the same rule as the host's resume().
  // A stored question survives its run; without the dialog there is no way to
  // answer it, and the host's `respond` continues the turn from the tool result.
  if (!run?.hitl || !opts.reask) return
  dispatchTuiAgentEvent(
    {
      type: 'hitl',
      id: run.hitl.id,
      prompt: run.hitl.prompt,
      ...(run.hitl.kind ? { kind: run.hitl.kind } : {}),
      ...(run.hitl.shell ? { shell: run.hitl.shell } : {}),
      ...(run.hitl.options?.length ? { options: run.hitl.options } : {}),
      ...(run.hitl.present ? { kind: 'present' as const, present: run.hitl.present } : {}),
    },
    dispatch,
    ctx,
  )
}
