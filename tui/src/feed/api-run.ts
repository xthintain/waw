import { CONTINUE_HINT, errorText } from './session-turn.js'
import { randomUUID } from 'node:crypto'

import { ActionQueue } from '../agent/action-queue.js'
import { compactNote, MEASURED_PROMPT_MIN_RATIO, toCompactionSummary } from '../agent/context.js'
import { saveCompactionArchive } from '../agent/compaction-archive.js'

import { isTaskNotice } from '../agent/task-notice.js'

import { titleFrom } from '../local/history.js'

import { resolveAttachments } from '../local/attachments.js'

import type { SessionRunInfo } from '../local/history.js'

import type { HitlOption, RunParams, TurnSnapshot } from '../agent/types.js'

import { type StreamBlock } from '../ui-state/model.js'

import type { SessionConfig } from '../config/session-config.js'

import type { Feed } from './types.js'

import type { FeedCtx } from './api-context.js'
import type { SessionState } from './session-state.js'
import { boundRootFor, getSessionWorkspace } from '../agent/session-workspace.js'
import { removeSuggestion } from '../suggest/store.js'

/**
 * Does this conversation's checkpoint describe question `id`?
 *
 * The checkpoint is the only place a question survives its run (a cancelled
 * turn keeps `hitl`, a killed host persists it), so ownership is decided by the
 * question id — not by the status word, which changes as the run is parked,
 * cancelled or answered.
 */
function ownsHitl(checkpoint: SessionState['checkpoint'], id: string): boolean {
  const hitl = checkpoint?.hitl
  return Boolean(hitl && (hitl.id === id || hitl.callId === id))
}

export function runApi(
  ctx: FeedCtx,
): Pick<Feed, 'run' | 'queue' | 'respond' | 'setReasoning' | 'cancel' | 'isRunning'> {
  return {
    isRunning(sessionId) {
      const state = sessionId ? ctx.states.get(sessionId) : ctx.activeState()
      return Boolean(state?.controller)
    },
    run(prompt, runOpts = {}) {
      const state = ctx.stateForCall(runOpts.sessionId)
      // One run per conversation. A different conversation may run concurrently —
      // its own controller, queue and history make that safe.
      if (state.controller) return
      const runController = new AbortController()
      state.controller = runController
      const q = new ActionQueue()
      state.queue = q
      // Capture BEFORE the async work: a later selection must not re-label this
      // run's events or save the transcript under a different conversation.
      const runSessionId = state.id
      const runStartedAt = state.startedAt
      const runRequestId = randomUUID()
      /**
       * Has a NEWER run taken this conversation?
       *
       * `cancel()` releases the slot immediately so the next message is not
       * silently ignored; the cancelled run keeps unwinding for another tick or
       * two. Without this check its `onTurnEnd` would append its blocks to the
       * new run's transcript and its final save would persist a conversation
       * that never happened. `null` means "cancelled, nothing took over" — that
       * run still owns the slot and must record its `interrupted` header.
       */
      const superseded = (): boolean =>
        state.controller !== null && state.controller !== runController
      // Resolve the provider BEFORE the async work, from a private config copy:
      // another conversation may pick a different model while this one is queued
      // behind a summary, and a process-wide pointer would hand it the wrong one.
      const scoped = ctx.llmForRun(state, runOpts)
      const runEffort = scoped?.effort ?? ctx.effort
      // From here until the run settles, this conversation has a checkpoint:
      // a host that dies, an interrupt, or a HITL stall all leave a record of
      // where the turn stopped (see `resume`).
      state.checkpoint = { requestId: runRequestId, status: 'running' }
      const runStartedMs = Date.now()
      state.abortReason = undefined
      state.runError = null
      /**
       * What this conversation is titled, for the saves below.
       *
       * A runtime notice is not something anyone asked: the settle of a
       * background task must not rename the conversation, or the sidebar would
       * relabel it every time a task finishes. Fall back to the first message the
       * person actually typed, and only use the notice when there is none.
       */
      let firstUserText = ''
      for (const block of state.blocks) {
        if (block.kind === 'user' && !isTaskNotice(block.text)) {
          firstUserText = block.text
          break
        }
      }
      // A slash expansion's title hint is the command the user typed, not the
      // instruction the shell built from it.
      const turnText = runOpts.displayPrompt?.trim() || prompt
      // The FIRST turn names the conversation. Using the current turn renamed a
      // thread on every save until the model chose a title — a goal's
      // system-started `activate` run retitled the chat `/goal activate`.
      const titleSeed = firstUserText || turnText
      // Say what this run will use, not what the header guesses: a run can pick a
      // different model from the process default, and a client needs the moment
      // it began to keep its elapsed-time display honest across a reconnect.
      // A new turn answers whatever the previous one offered: options left
      // under the last reply would otherwise sit below a fresh answer, and a
      // reload would bring them back from the snapshot. Clear before announcing
      // the run so every client drops them at the same moment.
      void removeSuggestion(ctx.cfg.workspaceRoot, runSessionId).catch(() => undefined)
      ctx.emit({ type: 'suggestions', suggestion: null }, runSessionId)
      ctx.emit(
        {
          type: 'run_started',
          startedAt: new Date(runStartedMs).toISOString(),
          ...(scoped ? { model: scoped.model } : {}),
          effort: runEffort,
          limitTokens: ctx.runtime.contextTokens,
          thresholdTokens: ctx.thresholdTokens(),
        },
        runSessionId,
        runRequestId,
      )

      /**
       * Report the end of this run exactly once.
       *
       * The body, the rejection path and an early return can all reach the end
       * (an abort may either throw or return before the first model call), so
       * the guard keeps a client from seeing two terminal events for one run.
       */
      let runSettled = false
      /** The provider's terminal reason, from the runner's closing state event. */
      let runReason: string | undefined
      const finishRun = (outcome: 'done' | 'interrupted', message?: string): void => {
        if (runSettled) return
        runSettled = true
        if (outcome === 'interrupted') {
          ctx.emit(
            {
              type: 'interrupted',
              reason: state.abortReason ?? 'user_interrupt',
            },
            runSessionId,
            runRequestId,
          )
        }
        if (message) ctx.emit({ type: 'error', message }, runSessionId, runRequestId)
        ctx.emit(
          { type: 'run_ended', outcome, ...(runReason ? { reason: runReason } : {}) },
          runSessionId,
          runRequestId,
        )
      }

      const runPromise = (async () => {
        // Unified timeline step 1: publish the pre-compact context reading for this turn.
        ctx.emitStats(
          state,
          {
            compressed: state.compressed,
            compressing: false,
            blocking: false,
            phase: 'idle',
            reason: 'run-start',
          },
          runRequestId,
          prompt,
        )
        // Unified timeline step 2: explicit blocking compaction if this turn crosses
        // the threshold, so THIS run sends the compacted history immediately.
        const preCompact = await ctx.compactBlocking(state, {
          prompt,
          signal: runController.signal,
          forRequest: runRequestId,
          llm: scoped?.provider,
        })
        if (runController.signal.aborted) return
        if (preCompact.compacted && preCompact.report) {
          const limit = ctx.runtime.contextTokens
          const threshold = ctx.runtime.compactThreshold
          const noteBlock: StreamBlock = {
            kind: 'meta',
            metaKind: 'compaction',
            text: compactNote(preCompact.report, limit, threshold),
            compaction: toCompactionSummary(preCompact.report, {
              limitTokens: limit,
              thresholdTokens: ctx.thresholdTokens(),
            }),
          }
          state.blocks.push(noteBlock)
          ctx.emit({ type: 'block', block: noteBlock }, runSessionId, runRequestId)
        }
        // The run's own model is worth stating: the header otherwise shows the
        // session default while this run talks to something else.
        if (scoped && (runOpts.model || runOpts.modelId || runOpts.provider)) {
          ctx.emit(
            {
              type: 'metrics',
              metrics: {
                model: scoped.model,
                reasoning: runEffort,
              },
            },
            runSessionId,
            runRequestId,
          )
        }

        // The session's own array, so this run continues the conversation instead
        // of starting a new one. Read AFTER consumeSummary: a merge may replace it.
        const messages: RunParams['messages'] = state.history
        /**
         * Write one snapshot of this session. `blocks` is the FULL transcript
         * (previous runs + the snapshot's own blocks); progress snapshots arrive
         * while the run streams, before the final `onTurnEnd`.
         */
        const persistRun = (
          snap: TurnSnapshot,
          blocks: StreamBlock[],
          run?: SessionRunInfo,
        ): void => {
          // A superseded run's snapshot describes blocks the new run never
          // produced (and a history the new run is already appending to).
          if (superseded()) return
          // Bind the whole configuration to the session, not just the ctx.kernel's
          // half: the header line carries model / reasoning ctx.effort / chip order
          // / panes so reopening a conversation can restore how it was set up.
          let config: SessionConfig | undefined
          try {
            config = ctx.sessionConfig?.()
          } catch {
            /* a failing provider must never lose the transcript */
          }
          // Where this run stands, so a later `resume` can tell a finished turn
          // from one that stopped. The checkpoint is the live truth (respond()
          // and cancel() update it); the fallback covers the moment after it was
          // cleared.
          const runInfo: SessionRunInfo =
            run ??
            (state.checkpoint?.requestId === runRequestId
              ? {
                  status: state.checkpoint.status,
                  ...(state.checkpoint.hitl ? { hitl: state.checkpoint.hitl } : {}),
                }
              : { status: runController.signal.aborted ? 'interrupted' : 'done' })
          // Through the CONNECTOR, so turning the session module off stops the
          // log rather than leaving this call site running. The result is not
          // reported to the transcript: the user turned it off deliberately, and
          // a note per turn would be noise about a decision they made.
          ctx.kernel.connectors.session.save({
            meta: {
              id: runSessionId,
              title: state.manualTitle ?? titleFrom(titleSeed),
              createdAt: runStartedAt,
              updatedAt: Date.now(),
              workspaceRoot: boundRootFor(runSessionId, ctx.cfg.workspaceRoot),
              // WHICH KIND of root that is. The header otherwise carries a bare
              // path, so reopening a remote session on a machine where the same
              // path exists (both sides are Linux homes) would bind it locally
              // and quietly run its tools on the wrong host.
              workspaceKind: getSessionWorkspace(runSessionId)?.kind ?? 'local',
              run: runInfo,
              ...(state.parentId ? { kind: 'parallel' as const, parentId: state.parentId } : {}),
              // The whole record: the drawer/rail need the id, title, claims and
              // lock views after a restart, not only the summary fields.
              ...(state.parallel ? { parallel: { ...state.parallel } } : {}),
              ...(config ? { config } : {}),
            },
            messages: snap.messages,
            blocks,
            // Only a mid-answer checkpoint carries one; every later save omits it,
            // which is what clears the draft off the file.
            ...(snap.pendingText ? { draft: snap.pendingText } : {}),
          })
        }
        // Resolved here rather than in the host: a run started from the TUI UI
        // and one from the desktop must see the same attachments, and a vanished
        // id is dropped instead of failing the turn.
        const attachments = await resolveAttachments(ctx.cfg.configDir, runOpts.attachmentIds)
        if (runController.signal.aborted) return
        const params: Omit<RunParams, 'workspaceRoot' | 'systemPrompt' | 'tools'> = {
          prompt,
          ...(runOpts.displayPrompt ? { displayPrompt: runOpts.displayPrompt } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(runOpts.suppressUserTurn ? { suppressUserTurn: true } : {}),
          ...(runOpts.autoApproveTools ? { autoApproveTools: true } : {}),
          sessionId: runSessionId,
          signal: runController.signal,
          messages,
          actionQueue: q,
          // Runtime notices share the per-conversation array: a finished child
          // merges into THIS parent even if the UI moved on.
          notices: state.notices,
          ...(runOpts.parallel ? { parallel: runOpts.parallel } : {}),
          // Per-run: a background summary, the model choice and the title sink all
          // belong to THIS conversation, not to whatever the UI is showing.
          runtime: {
            ...(scoped ? { llm: scoped.provider } : {}),
            ...(scoped
              ? {
                  noticeContext: {
                    model: scoped.model,
                    ...(runOpts.provider ? { provider: runOpts.provider } : {}),
                    ...(runOpts.baseUrl ? { url: runOpts.baseUrl } : {}),
                  },
                }
              : {}),
            contextSummary: ctx.summaryPortFor(state),
            contextCalibration: state.calibration,
            getContextCalibration: () => state.calibration,
            ...(ctx.cfg.configDir
              ? {
                  saveCompactionArchive: async (archiveInput) => {
                    const saved = await saveCompactionArchive(ctx.cfg.configDir, {
                      sessionId: runSessionId,
                      ...archiveInput,
                    })
                    return saved.id
                  },
                }
              : {}),
            contextCompressed: state.compressed,
            fileEdits: state.editLedger,
            onSessionTitle: (title) => ctx.setSessionTitle(state, title),
          },
          onHtl: (id: string, prompt: string, options?: HitlOption[]) =>
            new Promise<string>((resolve, reject) => {
              const callId = id.startsWith('hitl-') ? id.slice('hitl-'.length) : id
              state.pending.set(id, {
                resolve,
                reject,
                callId,
                prompt,
                ...(options ? { options } : {}),
              })
              // Parked on a human: record which question, so a resumed run can
              // re-ask it instead of continuing past a tool call nobody approved.
              if (state.checkpoint?.requestId === runRequestId) {
                state.checkpoint = {
                  requestId: runRequestId,
                  status: 'awaiting_hitl',
                  hitl: { id, callId, prompt, ...(options ? { options } : {}) },
                }
              }
            }),
          /**
           * Checkpoints keep the session resumable (and make a first turn appear
           * on disk at all) if the host is killed or WAW is restarted mid-run.
           */
          onProgress: (snap: TurnSnapshot) => persistRun(snap, [...state.blocks, ...snap.blocks]),
          onTurnEnd: (snap: TurnSnapshot) => {
            // The runner only knows the current run's blocks. Append them to THIS
            // session's transcript, even if the UI moved on to another session —
            // but never once a NEWER run owns the conversation (see `superseded`).
            if (superseded()) return
            state.blocks = [...state.blocks, ...snap.blocks]
            persistRun(snap, state.blocks)
          },
        }
        for await (const e of ctx.kernel.run(params)) {
          /**
           * ONE meter, one number.
           *
           * The kernel emits its own estimate before every LLM call and the
           * provider's count after it. Relaying both verbatim made the chip
           * flip between them — and they disagree whenever the tokenizer does,
           * or whenever the gateway reports a delta instead of the prompt
           * (see `MEASURED_PROMPT_MIN_RATIO`). Every frame is rebuilt from the
           * session snapshot instead: calibrated, with the prompt/tool/history
           * split the tooltip draws, and with the same `lastStats` a resumed
           * client reads. A measured count still calibrates the estimate, but
           * only when it is plausible as a prompt size.
           */
          if (e.type === 'context_stats') {
            // Calibrate against the feed's own raw token sum so `statsSnapshot`
            // reproduces the provider's exact measured count and stays on the
            // same continuous curve on the very next turn (zero step jump).
            const feedRaw = ctx.rawTokenCount(state)
            const baseEstimate = feedRaw > 0 ? feedRaw : (e.estimatedTokens ?? 0)
            const ratio = e.measured && baseEstimate > 0 ? e.usedTokens / baseEstimate : 0
            const trusted = ratio >= MEASURED_PROMPT_MIN_RATIO && ratio <= 8
            if (trusted) state.calibration = ratio
            const isBlocking = Boolean(e.blocking ?? e.compressing)
            state.compacting = isBlocking
            if (e.compressed) state.compressed = true
            ctx.emitStats(
              state,
              {
                compressed: e.compressed,
                compressing: isBlocking,
                blocking: isBlocking,
                ...(e.phase ? { phase: e.phase } : { phase: isBlocking ? 'compacting' : 'idle' }),
                ...(typeof e.beforeTokens === 'number' ? { beforeTokens: e.beforeTokens } : {}),
                ...(typeof e.savedTokens === 'number' ? { savedTokens: e.savedTokens } : {}),
                ...(e.reason ? { reason: e.reason } : {}),
                ...(trusted && baseEstimate > 0
                  ? { measured: true, estimatedTokens: baseEstimate }
                  : {}),
              },
              runRequestId,
            )
            continue
          }
          if (e.type === 'metrics' && e.metrics.ctxUsed !== undefined) {
            // `context_stats` is the single calibrated authority for context fill;
            // forward only non-context metrics so uncalibrated `ctxUsed` cannot fight it.
            const { ctxUsed: _dropped, ...rest } = e.metrics
            if (Object.keys(rest).length > 0) {
              ctx.emit({ type: 'metrics', metrics: rest }, runSessionId, runRequestId)
            }
            continue
          }
          if (e.type === 'block' && e.block.kind === 'tool') {
            ctx.parallel?.onToolBlock(runSessionId, e.block)
          }
          // A provider failure is reported by the runner as a failed close, not
          // thrown, so a parallel child would otherwise record "done" with an
          // empty transcript. The detail stays in the transcript; the task only
          // needs the fact so the rail can show 失败.
          if (e.type === 'block' && e.block.kind === 'close' && e.block.label === 'failed') {
            state.runError ??= 'run failed'
          }
          if (e.type === 'hitl') {
            const waiter = state.pending.get(e.id)
            if (waiter) {
              if (e.kind) waiter.kind = e.kind
              if (e.shell) waiter.shell = e.shell
            }
            if (state.checkpoint?.hitl?.id === e.id) {
              state.checkpoint = {
                ...state.checkpoint,
                hitl: {
                  ...state.checkpoint.hitl,
                  ...(e.kind ? { kind: e.kind } : {}),
                  ...(e.shell ? { shell: e.shell } : {}),
                },
              }
            }
          }
          // The runner reports why it stopped (wire stop reason) on its closing
          // state frame; carry it into the SSE `run_ended` so a client does not
          // have to parse the run ledger.
          if (e.type === 'state' && e.state === 'done' && e.reason) runReason = e.reason
          ctx.emit(e, runSessionId, runRequestId)
          // The ctx.kernel's closing block is where a run's own timing appears.
          // Reported as `run_timing` so a client that reconnects mid-run can
          // draw the finished duration instead of guessing from arrival times.
          if (e.type === 'block' && e.block.kind === 'close' && e.block.stats) {
            ctx.emit(
              {
                type: 'run_timing',
                elapsedMs: Date.now() - runStartedMs,
                endedAt: new Date().toISOString(),
              },
              runSessionId,
              runRequestId,
            )
          }
        }
        // An aborted run stops the model stream the same way a finished one
        // does, so "the loop ended" is NOT "the turn is complete": the user's
        // cancel must keep the checkpoint `interrupted`, or the stored header
        // would say `done` and a later resume would find nothing to continue.
        const aborted = runController.signal.aborted
        // Web's `publishStalledGoal`: reaching the end with the goal still
        // `active` means the pursuit loop stopped, so nothing will drive it any
        // more. Marking it interrupted is what lets the capsule say 异常暂停
        // instead of claiming a run that is not coming; the goal module ignores
        // every other status (a clarify turn ends by design).
        if (!superseded() && !state.parentId && ctx.kernel.modules.isEnabled('goal')) {
          const goalApi = ctx.kernel.modules.get<{
            markInterrupted?: (
              reason: 'interrupt' | 'disconnect' | 'max_iterations',
              sessionId?: string,
            ) => Promise<unknown>
          }>('goal')
          void goalApi?.markInterrupted?.('interrupt', runSessionId)?.catch(() => {})
        }
        // A run that reached its final turn is complete: there is nothing left
        // to resume, and a stale checkpoint would let `resume` re-answer it.
        if (!aborted && state.checkpoint?.requestId === runRequestId) state.checkpoint = null
        // The per-turn save happened while the run was still "running"; this one
        // records how it ended, which is how a later `resume` tells a completed
        // conversation from one that was stopped mid-answer.
        persistRun(
          { messages: state.history, blocks: state.blocks, title: titleSeed },
          state.blocks,
          {
            status: aborted ? 'interrupted' : 'done',
          },
        )
        ctx.emitStats(state, { compressing: ctx.summaryActive(state), reason: 'run' }, runRequestId)
        finishRun(aborted ? 'interrupted' : 'done')
      })()
        .catch((err) => {
          const aborted = runController.signal.aborted
          state.runError = aborted ? null : errorText(err)
          if (state.checkpoint?.requestId === runRequestId) {
            // Aborted means the user (or a session switch) stopped it and it can
            // be continued; anything else is a failure to retry, not resume.
            state.checkpoint = aborted ? { ...state.checkpoint, status: 'interrupted' } : null
          }
          // An aborted run is not an error: the web agent reports `interrupted`,
          // and a client that painted "run failed" over a user's own cancel
          // would be lying about what happened.
          ctx.emit({ type: 'state', state: aborted ? 'done' : 'err' }, runSessionId, runRequestId)
          // Web's `run_ended.outcome` is only done/interrupted: a failure is
          // reported by the `error` event above, and the run still "ended".
          finishRun(aborted ? 'interrupted' : 'done', aborted ? undefined : errorText(err))
        })
        .finally(() => {
          // An abort before the first model call returns early instead of
          // throwing; without this the client would see a run that never ends.
          if (!runSettled) finishRun(runController.signal.aborted ? 'interrupted' : 'done')
          if (state.queue === q) {
            q.clear()
            state.queue = null
          }
          if (state.controller === runController) state.controller = null
          if (state.done === runPromise) state.done = null
          // A turn's file claims last exactly as long as the turn; a later run
          // re-claims what it writes.
          ctx.parallel?.releaseSession(runSessionId)
        })
      state.done = runPromise
    },
    queue(text, sessionId, attachmentIds) {
      const state = sessionId ? ctx.states.get(sessionId) : ctx.activeState()
      if (!state?.queue) return
      const queue = state.queue
      const ids = (attachmentIds ?? []).filter((id) => typeof id === 'string' && id.length > 0)
      // Enqueue FIRST, then resolve the files. Resolving is I/O (an index read
      // plus, for images, a base64 read of the blob), and a run that drains in
      // between would answer the interjection as bare text while the transcript
      // showed its thumbnail — the exact bug this ordering prevents.
      const { seq, item } = queue.enqueue(text)
      // The web agent answers a queued interjection with `queued` + its seq, so
      // the client can tell "accepted into the turn" from "lost on the way".
      ctx.emit({ type: 'queued', seq, text }, state.id, state.checkpoint?.requestId)
      if (ids.length === 0) return
      queue.beginAttach()
      void (async () => {
        try {
          const attachments = await resolveAttachments(ctx.cfg.configDir, ids)
          if (attachments.length === 0) return
          item.attachments = attachments
          // Same seam a normal turn uses, so the attachment module being off
          // means "text only" here too instead of a second code path.
          const enriched = await ctx.kernel.pipelines.inputEnrich.run({
            prompt: text,
            messages: [],
            attachments,
          })
          if (enriched.content !== undefined) item.content = enriched.content
        } finally {
          queue.endAttach()
        }
      })()
    },
    respond(id, answer, sessionId) {
      // The conversation that OWNS the question wins. A client that omits
      // `sessionId` (the desktop did) must not have its answer filed under
      // whichever conversation happens to be in front — the waiter lives in the
      // session that asked, and so does the checkpoint.
      const state =
        (sessionId ? ctx.states.get(sessionId) : undefined) ??
        [...ctx.states.values()].find((s) => s.pending.has(id)) ??
        [...ctx.states.values()].find((s) => ownsHitl(s.checkpoint, id)) ??
        ctx.activeState()
      if (!state) return false
      const p = state.pending.get(id)
      if (p) {
        p.resolve(answer)
        state.pending.delete(id)
        // The question is answered, so the checkpoint describes a run that is
        // working again — resuming now would re-ask what was just answered.
        if (state.checkpoint?.hitl?.id === id) {
          state.checkpoint = { requestId: state.checkpoint.requestId, status: 'running' }
        }
        // Everyone watching this conversation should close the same dialog, not
        // only the client that answered (web agent's `hitl_resolved`).
        ctx.emit({ type: 'hitl_resolved', id, callId: p.callId }, state.id)
        return true
      }
      // No live waiter: the run that asked is gone (cancelled, or this host was
      // restarted). The answer is still valid — feed it back as the tool result
      // and continue, exactly like the web agent's offline hitl_response path.
      //
      // The checkpoint STATUS is deliberately not required to be
      // `awaiting_hitl`: cancelling a parked run keeps the question (status
      // becomes `interrupted`), and refusing the answer there threw away the
      // only way to resolve it. `hitl` being present IS the question.
      const question = state.checkpoint?.hitl
      if (!question || !ownsHitl(state.checkpoint, id)) return false
      // A live run that lost its waiter must not be joined by a second one.
      if (state.controller) return false
      const { callId } = question
      state.checkpoint = null
      state.history.push({ role: 'tool', tool_call_id: callId, content: answer })
      ctx.emit({ type: 'hitl_resolved', id, callId }, state.id)
      void ctx.api.run(CONTINUE_HINT, { sessionId: state.id })
      return true
    },
    setReasoning(next, sessionId) {
      const state = sessionId ? ctx.states.get(sessionId) : ctx.activeState()
      if (!state) {
        if (next === ctx.effort) return
        ctx.effort = next
        // Session-only: the switch changes what the ctx.kernel requests from the next
        // turn on, and is deliberately NOT written back to config.json.
        ctx.emit({ type: 'block', block: { kind: 'meta', text: `reasoning → ${next}` } })
        ctx.emit({ type: 'metrics', metrics: { reasoning: next } })
        return
      }
      if ((state.reasoning ?? ctx.effort) === next) return
      state.reasoning = next
      ctx.emit({ type: 'block', block: { kind: 'meta', text: `reasoning → ${next}` } }, state.id)
      ctx.emit({ type: 'metrics', metrics: { reasoning: next } }, state.id)
    },
    cancel(sessionId) {
      const state = sessionId ? ctx.states.get(sessionId) : ctx.activeState()
      if (!state) return
      // A cancel is the user's interrupt unless the caller already said why
      // (regenerate, shutdown). Never overwrite a truthful reason.
      state.abortReason ??= 'user_interrupt'
      // Remember the question the run was parked on: cancelling must not throw
      // away the ability to answer it later (web agent keeps it in the
      // `awaiting_hitl` checkpoint and re-asks on resume).
      const [hitlId, waiter] = [...state.pending.entries()][0] ?? []
      if (state.checkpoint && state.checkpoint.status !== 'interrupted') {
        state.checkpoint = {
          ...state.checkpoint,
          status: 'interrupted',
          ...(state.checkpoint.hitl || !hitlId || !waiter
            ? {}
            : {
                hitl: {
                  id: hitlId,
                  callId: waiter.callId,
                  prompt: waiter.prompt,
                  ...(waiter.kind ? { kind: waiter.kind } : {}),
                  ...(waiter.shell ? { shell: waiter.shell } : {}),
                  ...(waiter.options ? { options: waiter.options } : {}),
                  ...(waiter.present ? { present: waiter.present } : {}),
                },
              }),
        }
      }
      // Reject any pending HITL so the ctx.kernel's awaits unwedge instead of hanging.
      for (const { reject } of state.pending.values()) reject(new Error('aborted'))
      state.pending.clear()
      state.controller?.abort() // do NOT clear ctx.subs — a later run() reuses them
      // Release the run slot now, not in the aborted run's finally: a user who
      // cancels and immediately sends again must not be silently ignored. The
      // finally block checks controller identity before clearing.
      state.controller = null
      state.queue?.clear()
      state.queue = null
    },
  }
}
