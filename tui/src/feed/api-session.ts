import { statSync } from 'node:fs'

import {
  CONTINUE_HINT,
  resumableStatus,
  trimBlocksToLastUserTurn,
  trimBlocksToUserTurnFromEnd,
  trimToLastUserTurn,
  trimToUserTurnFromEnd,
  userText,
} from './session-turn.js'
import {
  listSessions,
  loadSession,
  recoverDraft,
  repairedTranscript,
  saveSession,
  titleFrom,
} from '../local/history.js'

import {
  boundRootFor,
  getSessionWorkspace,
  localWorkspace,
  setSessionWorkspace,
} from '../agent/session-workspace.js'

import { canonicalRoot } from '../local/session-scope.js'

import { createSessionState, stateFor, type SessionState } from './session-state.js'

import { findDanglingToolCall } from './restart-wake.js'

import type { StreamBlock } from '../ui-state/model.js'
import { createNotice, noticeMetaBlock } from '../agent/notice.js'

import { compactNote, toCompactionSummary } from '../agent/context.js'

import { compressContextExtractively, isSummaryMessage } from '../agent/context-summary.js'

import type { Feed } from './types.js'

import type { FeedCtx } from './api-context.js'

export function sessionApi(
  ctx: FeedCtx,
): Pick<
  Feed,
  | 'sessions'
  | 'session'
  | 'sessionSnapshot'
  | 'writeSessionFile'
  | 'newSession'
  | 'compact'
  | 'compactOutcome'
  | 'resume'
  | 'wakeAfterRestart'
  | 'runState'
  | 'liveRuns'
  | 'regenerate'
  | 'editAndResend'
  | 'dispose'
  | 'currentSessionId'
  | 'hasSession'
  | 'presentAsset'
> {
  /** A conversation that owns its transcript answers from memory, not the file. */
  const liveView = (state: SessionState) => ({
    blocks: state.blocks,
    title: state.manualTitle ?? '',
    contextStats: ctx.statsSnapshot(state),
  })
  /**
   * The run view of a conversation THIS process is holding.
   *
   * One construction for `/run-state` and the connect snapshot: two writers of
   * the same fact must not describe a parked question differently, or one of
   * them will hand the client a question with no options to answer.
   */
  const liveRunView = (state: SessionState) => {
    const cp = state.checkpoint
    return {
      live: true,
      status: cp?.status ?? ('running' as const),
      ...(cp?.requestId ? { requestId: cp.requestId } : {}),
      ...(cp?.hitl ? { hitl: cp.hitl } : {}),
    }
  }
  /** Load a session if cold, then abort any in-flight run and wait for it to settle. */
  const prepareSessionForRewrite = async (
    sessionId?: string,
  ): Promise<{ id: string; state: SessionState } | null> => {
    const id = sessionId ?? ctx.activeId ?? undefined
    if (!id) return null
    let state = ctx.states.get(id)
    if (!state) {
      await ctx.api.session?.(id)
      state = ctx.states.get(id)
    }
    if (!state) return null
    // Stop the run in flight and let it settle BEFORE rewriting the history:
    // its finally block appends the aborted turn, and it would otherwise land
    // on top of the trimmed one.
    if (state.controller) {
      // Label the abort before cancel() runs: the settling catch reads this to
      // report `interrupted{reason}` truthfully.
      state.abortReason = 'regenerate'
      ctx.api.cancel(id)
      const settled = state.done
      if (settled) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          settled,
          new Promise<void>((r) => {
            timer = setTimeout(r, 2_000)
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer)
        })
      }
    }
    return { id, state }
  }
  return {
    async sessions() {
      // Prefer metadata SQLite (no body). Fall back to JSONL headers.
      try {
        const { listMetaSessions, syncMetaSessionsFromJsonl } = await import('../local/meta-db.js')
        let rows = listMetaSessions(ctx.cfg.configDir)
        if (rows.length === 0) {
          await syncMetaSessionsFromJsonl(ctx.cfg.configDir)
          rows = listMetaSessions(ctx.cfg.configDir)
        }
        if (rows.length > 0) {
          // A parallel child is a secondary record of its parent, not a
          // top-level conversation: the desktop groups it under the main one.
          return rows
            .filter((row) => !row.parentId)
            .map(({ id, title, createdAt, updatedAt, workspaceRoot }) => ({
              id,
              title,
              createdAt,
              updatedAt,
              workspaceRoot,
            }))
        }
        return (await listSessions(ctx.cfg.configDir)).filter((meta) => !meta.parentId)
      } catch {
        try {
          return (await listSessions(ctx.cfg.configDir)).filter((meta) => !meta.parentId)
        } catch {
          return []
        }
      }
    },
    async session(id) {
      try {
        // A conversation with a run in flight OWNS its transcript. The file on
        // disk is a checkpoint that lags the live turn, so reloading it would
        // drop the answer being written — and tearing the run down first (an
        // earlier version called `stopRun` here) killed it outright. The desktop
        // keeps several conversations open at once and opens them by id, so
        // answer from memory and leave the run alone.
        const live = ctx.states.get(id)
        if (live?.controller) return liveView(live)
        // Claim this open. `loadSession` yields, so a `/new` or another
        // `/resume <id>` can land while the file is being read; the one that
        // arrived LAST is the intent, and this one must not adopt anything
        // (`activeId` included — a stale adoption would save the next turn into
        // a conversation the user already left).
        const adopt = ++ctx.adoptSeq
        const loaded = await loadSession(ctx.cfg.configDir, id)
        if (!loaded) return null
        // A run this process does not hold cannot be writing the file: whatever
        // draft is on it came from a killed process. Promote it here as well as at
        // boot repair, so a client that never repairs (the Ink CLI) still opens a
        // conversation that shows what was written before the crash.
        const file = recoverDraft(loaded)
        if (ctx.adoptSeq !== adopt) {
          // A newer intent (another `/resume`, or `/new`) arrived while this
          // file was being read. Answer the request — an HTTP client still gets
          // its transcript — but do NOT adopt it: moving `activeId` here would
          // undo the newer intent and route the next turn into this session.
          // No workspace rebind either: nothing is being opened.
          return { blocks: repairedTranscript(file.messages, file.blocks), title: file.meta.title }
        }
        // A resumed conversation keeps the directory it was recorded in. Without
        // this, opening a session from A while waw runs in B lets its next turn
        // write into B: the transcript says one project and the tools touch
        // another. Three conditions, each earned: no binding exists already (an
        // explicit workspace::switch or the desktop's hydrated one wins), the
        // header says the root is LOCAL (a remote path can exist here too — two
        // Linux homes look alike), and the directory exists on THIS machine (a
        // moved project must not point every tool at nothing).
        const savedRoot = file.meta.workspaceRoot?.trim()
        const savedLocal = (file.meta.workspaceKind ?? 'local') === 'local'
        if (savedLocal && savedRoot && !getSessionWorkspace(file.meta.id)) {
          const root = canonicalRoot(savedRoot)
          try {
            if (root && statSync(root).isDirectory()) {
              setSessionWorkspace(file.meta.id, localWorkspace(root))
            }
          } catch {
            // Moved or unreadable: keep the process root rather than bind a path
            // that does not exist.
          }
        }
        // Adopt it: the next run continues THIS conversation (messages included), and
        // further turns append to the same session file. Restoring only the visible
        // transcript would bring the picture back without the memory of it.
        const state = stateFor(ctx.states, file.meta.id, file.meta.createdAt)
        // `loadSession` yields. Two requests for the same unopened conversation
        // (`/run` and `/resume`, or a client's body load racing its send) both
        // pass the check above and both await the file; the first one back can
        // start a run while the second is still reading. Re-check HERE, or the
        // late one aborts that run and overwrites its turn with the stale file.
        if (state.controller) return liveView(state)
        // A child keeps its parent link on reopen; without it the next save
        // would write a header with no `parentId` and the child would surface as
        // a top-level conversation after the restart.
        state.parentId = file.meta.parentId ?? null
        state.parallel = file.meta.parallel ?? state.parallel
        ctx.abortSummary(state)
        ctx.stopRun(state)
        // The stored conversation replaces whatever this process held. Its header
        // says where the last run stopped, so `resume` can continue a turn that
        // ended with the host (a completed one records `done` and is not resumed).
        const storedRun = file.meta.run
        state.checkpoint =
          storedRun && resumableStatus(storedRun.status)
            ? {
                requestId: '',
                status: storedRun.status,
                ...(storedRun.hitl ? { hitl: storedRun.hitl } : {}),
              }
            : null
        // Opening a child transcript is a VIEW of the parent's secondary record;
        // it must not take the host's active-session slot, or the next plain
        // `/run` (no sessionId) would start inside the hidden child.
        if (!state.parentId) ctx.activeId = state.id
        state.startedAt = file.meta.createdAt
        // A stored title may be the model's own naming; keep it across resumes.
        state.manualTitle = file.meta.title || null
        state.history = file.messages
        // Repair sessions written before the transcript was accumulated: those
        // files kept every message but only the last run's blocks.
        state.blocks = repairedTranscript(file.messages, file.blocks)
        state.historyVersion += 1
        state.compressed = file.messages.some(isSummaryMessage)
        const stats = ctx.emitStats(state, {
          compressed: state.compressed,
          compressing: false,
          reason: 'resume',
        })
        return { blocks: state.blocks, title: file.meta.title, contextStats: stats }
      } catch {
        return null
      }
    },
    async sessionSnapshot(id) {
      const live = ctx.states.get(id)
      if (live) {
        // A conversation named from the sidebar keeps that name in meta.sqlite,
        // not in the in-memory state; without this fallback every snapshot of
        // it would store an untitled conversation and the restored copy would
        // come back under a generic name.
        let title = live.manualTitle ?? live.parallel?.title ?? ''
        if (!title) {
          try {
            const { listMetaSessions } = await import('../local/meta-db.js')
            title = listMetaSessions(ctx.cfg.configDir).find((row) => row.id === id)?.title ?? ''
          } catch {
            /* meta cache best-effort */
          }
        }
        // Read the in-memory copy: it is the only place a completed turn that
        // has not been flushed yet is visible in full.
        return {
          running: Boolean(live.controller),
          title,
          createdAt: live.startedAt,
          workspaceRoot: boundRootFor(live.id, ctx.cfg.workspaceRoot),
          messages: live.history,
          blocks: live.blocks,
        }
      }
      const loaded = await loadSession(ctx.cfg.configDir, id)
      if (!loaded) return null
      // Same rule as `session()`: a draft on a file nobody is writing came from a
      // killed run, and the stored copy should carry what it had written.
      const file = recoverDraft(loaded)
      return {
        // Nothing in memory means nothing is writing this file in this process.
        running: false,
        title: file.meta.title,
        createdAt: file.meta.createdAt,
        workspaceRoot: file.meta.workspaceRoot,
        messages: file.messages,
        blocks: file.blocks,
      }
    },
    async writeSessionFile(file) {
      // Same chain the connector's sink appends to. A save already queued for
      // this id must land BEFORE the restored file, never after it.
      const write = ctx.sessionSaveChain.then(async () => {
        await saveSession(ctx.cfg.configDir, file)
        try {
          const { upsertMetaSession } = await import('../local/meta-db.js')
          upsertMetaSession(ctx.cfg.configDir, file.meta)
        } catch {
          /* meta cache best-effort */
        }
      })
      ctx.sessionSaveChain = write.catch(() => undefined)
      await write
    },
    newSession(opts = {}) {
      // Forget the conversation as well as the transcript, or the next run would
      // quietly keep talking to the old one through the history array.
      // Allocate id now so HTTP clients (desktop) can keep sidebar id in sync —
      // otherwise the next /run invents a different id and resume forever 404s.
      // `stopActive` defaults to true (a terminal abandons the conversation it
      // was showing). The desktop host passes false: "new chat" in a sidebar is
      // not "abandon the turn running in another project", and stopping the
      // host's active session there used to interrupt it.
      const previous = opts.stopActive === false ? null : ctx.activeState()
      if (previous) {
        ctx.abortSummary(previous)
        ctx.stopRun(previous)
      }
      // A new conversation supersedes any open still waiting on a file read.
      ctx.adoptSeq += 1
      const state = createSessionState()
      ctx.states.set(state.id, state)
      ctx.activeId = state.id
      ctx.emitStats(state, {
        usedTokens: 0,
        compressed: false,
        compressing: false,
        reason: 'run-start',
      })
      return state.id
    },
    compact(sessionId) {
      const state = sessionId ? ctx.states.get(sessionId) : ctx.activeState()
      // A run or compaction in flight owns the array; manual compaction must wait for it.
      if (!state || state.controller || state.compacting || !ctx.compactionEnabled()) return null
      ctx.abortSummary(state)
      const before = ctx.statsSnapshot(state).usedTokens
      const report = ctx.kernel.connectors.compaction.extract
        ? ctx.kernel.connectors.compaction.extract(state.history, ctx.cfg.llm.contextTokens, 0)
        : compressContextExtractively(state.history, {
            // trigger=0: manual /compact always runs down to the target.
            thresholdTokens: 0,
            contextLimitTokens: ctx.cfg.llm.contextTokens,
          })
      if (report) {
        state.compressed = true
        state.historyVersion += 1
        const after = ctx.statsSnapshot(state).usedTokens
        ctx.emitStats(state, {
          compressed: true,
          compressing: false,
          blocking: false,
          phase: 'done',
          beforeTokens: before,
          savedTokens: Math.max(0, before - after),
          reason: 'manual',
        })
      }
      return report
    },
    async compactOutcome(sessionId) {
      const state = sessionId ? ctx.states.get(sessionId) : ctx.activeState()
      if (!state) {
        return { ok: false, reason: 'nothing', note: '当前没有会话，/compact 未执行' }
      }
      if (state.controller || state.compacting) {
        return { ok: false, reason: 'busy', note: '当前有对话或压缩在进行，请稍后再试' }
      }
      if (!ctx.compactionEnabled()) {
        return { ok: false, reason: 'disabled', note: '压缩模块已禁用，/compact 未执行' }
      }
      const outcome = await ctx.compactBlocking(state, { force: true })
      if (outcome.compacted && outcome.report) {
        const limit = ctx.runtime.contextTokens
        const threshold = ctx.runtime.compactThreshold
        const compaction = toCompactionSummary(outcome.report, {
          limitTokens: limit,
          thresholdTokens: ctx.thresholdTokens(),
        })
        const note = compactNote(outcome.report, limit, threshold)
        const noteBlock = {
          kind: 'meta' as const,
          metaKind: 'compaction' as const,
          text: note,
          compaction,
        }
        state.blocks.push(noteBlock)
        ctx.emit({ type: 'block', block: noteBlock }, state.id)
        return {
          ok: true,
          note,
          report: outcome.report,
          compaction,
          compressing: false,
        }
      }
      return {
        ok: true,
        reason: 'nothing',
        note: '无需压缩：上下文未超过阈值，或已无可压缩的工具结果',
        compressing: false,
      }
    },
    async resume(sessionId) {
      const id = sessionId ?? ctx.activeId ?? undefined
      let state = id ? ctx.states.get(id) : ctx.activeState()
      if (!state && id) {
        // Never opened in this process: read the stored conversation back so the
        // continued run has its history, not just an empty shell.
        await ctx.api.session?.(id)
        state = ctx.states.get(id)
      }
      if (!state) return 'nothing'
      // Already working: resuming is a no-op rather than a second run.
      if (state.controller) return 'nothing'

      const cp = state.checkpoint
      // A QUESTION OUTRANKS THE STATUS WORD.
      //
      // A cancelled turn keeps its `hitl` (cancel() preserves it precisely so the
      // question stays answerable), and its status becomes `interrupted`. Keying
      // the re-ask on `awaiting_hitl` alone therefore turned "resume a parked
      // conversation" into "continue past an unanswered tool call" — the model
      // got a dangling tool_call and the question was lost for good. A checkpoint
      // that still names a question means that question is still open.
      if (cp?.hitl) {
        // Re-ask. The answer comes back through respond(), which appends the tool
        // result and continues — the same two-step the web agent uses when the
        // client reconnects while a question is outstanding.
        ctx.emit(
          {
            type: 'hitl',
            id: cp.hitl.id,
            prompt: cp.hitl.prompt,
            ...(cp.hitl.kind ? { kind: cp.hitl.kind } : {}),
            ...(cp.hitl.shell ? { shell: cp.hitl.shell } : {}),
            // A parked question must come back with its options, or a resumed
            // run asks the user to retype a choice the model had already framed.
            ...(cp.hitl.options ? { options: cp.hitl.options } : {}),
            // A parked gallery must come back as a gallery: a plain prompt
            // would ask a text question the model never wrote.
            ...(cp.hitl.present ? { kind: 'present' as const, present: cp.hitl.present } : {}),
          },
          state.id,
          cp.requestId,
        )
        return 'awaiting_hitl'
      }
      if (cp?.status === 'interrupted' || cp?.status === 'running') {
        // `running` is what the header says when the host died mid-answer: the
        // turn is simply not finished yet.
        ctx.api.run(CONTINUE_HINT, { sessionId: state.id })
        return 'started'
      }
      return 'nothing'
    },
    async wakeAfterRestart(input) {
      let state = ctx.states.get(input.sessionId)
      if (!state) {
        // Never opened in this process (the normal case after a restart): read
        // the stored conversation so the wake has the turn it must finish.
        await ctx.api.session?.(input.sessionId)
        state = ctx.states.get(input.sessionId)
      }
      if (!state) return 'nothing'
      if (state.controller) return 'nothing'
      // No unfinished turn means nothing to wake. Starting a run anyway would
      // answer a question nobody asked.
      if (!state.checkpoint) return 'nothing'

      const requestId = state.checkpoint.requestId || undefined
      const dangling = findDanglingToolCall(state.history)
      if (dangling) {
        // The tool call the old process never returned: its result is the
        // report, and settling it is what lets the run continue at all.
        state.history.push({ role: 'tool', tool_call_id: dangling.id, content: input.result })
        const block: StreamBlock = {
          kind: 'tool',
          name: dangling.name ?? 'host::restart',
          status: 'done',
          callId: dangling.id,
          durationMs: input.elapsedMs,
          output: input.result,
        }
        // Boot repair already turned the dead process's open tool card into an
        // error ("this tool recorded no result"). That card describes the SAME
        // call; leaving both would show the model's restart twice, once failed.
        let priorIndex = -1
        for (let i = state.blocks.length - 1; i >= 0; i -= 1) {
          const candidate = state.blocks[i]!
          if (
            candidate.kind === 'tool' &&
            candidate.status === 'err' &&
            candidate.name === block.name
          ) {
            priorIndex = i
            break
          }
        }
        if (priorIndex >= 0) state.blocks[priorIndex] = block
        else state.blocks.push(block)
        ctx.emit({ type: 'block', block }, state.id, requestId)
      } else {
        // The host went down before the assistant turn was committed. There is
        // no call to answer, so the report becomes a transcript note and the
        // run starts with a system prompt instead.
        const block: StreamBlock = noticeMetaBlock(
          createNotice({
            kind: 'host-restart',
            severity: 'info',
            title: '宿主重启',
            data: { error: input.result },
          }),
          input.result,
        )
        state.blocks.push(block)
        ctx.emit({ type: 'block', block }, state.id, requestId)
      }
      state.checkpoint = null
      state.historyVersion += 1
      ctx.api.run('[系统] TUI 宿主已重启', {
        sessionId: state.id,
        ...(dangling ? { suppressUserTurn: true } : {}),
      })
      return 'started'
    },
    async runState(sessionId) {
      const id = sessionId ?? ctx.activeId ?? undefined
      if (!id) return null
      const state = ctx.states.get(id)
      if (state) {
        const cp = state.checkpoint
        // `controller` is the only proof that this process is working on the
        // conversation. A parked run keeps it (the loop is waiting on the
        // answer); a turn left behind by a dead process does not.
        if (state.controller) return liveRunView(state)
        if (!cp) return null
        return {
          live: false,
          status: cp.status,
          ...(cp.requestId ? { requestId: cp.requestId } : {}),
          ...(cp.hitl ? { hitl: cp.hitl } : {}),
        }
      }
      // Not held in memory: answer from the stored header and leave it cold.
      // Adopting the conversation here would flip the host's active session
      // under whatever turn is actually running.
      const file = await loadSession(ctx.cfg.configDir, id).catch(() => null)
      const stored = file?.meta.run
      if (!stored || !resumableStatus(stored.status)) return null
      return {
        live: false,
        status: stored.status,
        ...(stored.hitl ? { hitl: stored.hitl } : {}),
      }
    },
    async liveRuns() {
      // Only runs this process is executing: a stored `running` header belongs
      // to a dead process, and publishing it would paint a spinner over a turn
      // nobody can finish.
      const runs: Array<{ sessionId: string; run: ReturnType<typeof liveRunView> }> = []
      for (const state of ctx.states.values()) {
        if (!state.controller) continue
        runs.push({ sessionId: state.id, run: liveRunView(state) })
      }
      return runs
    },
    async regenerate(sessionId, runOpts = {}) {
      const target = await prepareSessionForRewrite(sessionId)
      if (!target) return 'nothing'
      const { id, state } = target
      const trimmed = trimToLastUserTurn(state.history)
      if (!trimmed) return 'nothing'
      const last = trimmed[trimmed.length - 1]
      const prompt = last ? userText(last) : ''
      state.history = trimmed
      // Keep the user's turn on screen; everything after it is about to be
      // produced again.
      state.blocks = trimBlocksToLastUserTurn(state.blocks)
      state.historyVersion += 1
      state.checkpoint = null
      // `suppressUserTurn`: the history already ends with this user message.
      ctx.api.run(prompt, { ...runOpts, sessionId: id, suppressUserTurn: true })
      return 'started'
    },
    async editAndResend(sessionId, opts) {
      const prompt = opts.prompt.trim()
      if (!prompt || !Number.isInteger(opts.userTurnFromEnd) || opts.userTurnFromEnd < 0) {
        return 'nothing'
      }
      const { prompt: _prompt, userTurnFromEnd, ...runOpts } = opts
      const target = await prepareSessionForRewrite(sessionId)
      if (!target) return 'nothing'
      const { id, state } = target
      const trimmed = trimToUserTurnFromEnd(state.history, userTurnFromEnd, prompt)
      if (!trimmed) return 'nothing'
      state.history = trimmed
      state.blocks = trimBlocksToUserTurnFromEnd(state.blocks, userTurnFromEnd, prompt)
      state.historyVersion += 1
      state.checkpoint = null
      // Persist the trimmed snapshot before starting the replacement run so a
      // quick cancel or failure cannot resurrect the old branch from disk.
      if (ctx.api.writeSessionFile) {
        const existing = await loadSession(ctx.cfg.configDir, id).catch(() => null)
        const { run: _oldRun, ...baseMeta } = existing?.meta ?? {}
        const title = state.manualTitle ?? existing?.meta.title ?? titleFrom(prompt)
        const workspaceRoot =
          existing?.meta.workspaceRoot || boundRootFor(state.id, ctx.cfg.workspaceRoot)
        const config = ctx.sessionConfig?.() ?? existing?.meta.config
        await ctx.api.writeSessionFile({
          meta: {
            ...baseMeta,
            id,
            title,
            createdAt: existing?.meta.createdAt ?? state.startedAt,
            updatedAt: Date.now(),
            workspaceRoot,
            ...(config ? { config } : {}),
            ...(state.parentId ? { kind: 'parallel' as const, parentId: state.parentId } : {}),
            ...(state.parallel ? { parallel: state.parallel } : {}),
          },
          messages: state.history,
          blocks: state.blocks,
        })
      }
      // `suppressUserTurn`: the history already ends with this edited user message.
      ctx.api.run(prompt, { ...runOpts, sessionId: id, suppressUserTurn: true })
      return 'started'
    },
    dispose() {
      // Cancel first: a run in flight would otherwise be left holding a tool call
      // into a server we are about to kill.
      const settling: Promise<void>[] = []
      for (const state of ctx.states.values()) {
        ctx.abortSummary(state)
        for (const { reject } of state.pending.values()) reject(new Error('aborted'))
        state.pending.clear()
        // Shutdown, not a user's decision: label it so a run settling during
        // teardown reports `disconnect` rather than a bogus interrupt.
        state.abortReason ??= 'disconnect'
        state.controller?.abort()
        // The abort only starts the unwind. Its finally block writes the
        // transcript; returning before that loses the last turn of every
        // conversation the host was holding.
        if (state.done) settling.push(state.done.catch(() => undefined))
      }
      ctx.subs.clear()
      // The bridge is process-global; a disposed feed must stop being the
      // executor's write gate, or a later feed would route writes to dead state.
      ctx.parallel?.dispose()
      // Unload the bundled mechanisms before the hub: a timer that fires while
      // the process is going down would start a run against a ctx.kernel whose tool
      // servers are being killed. `dispose` is synchronous and idempotent.
      ctx.kernel.bundled.dispose()
      // The hub owns any plugin child processes. It is idempotent, and it must be
      // AWAITED — the SDK ends stdin and then signals, so exiting as soon as this
      // returns would race the reap and orphan the servers it was closing.
      //
      // Runs and saves get a bounded grace period: a wedged provider request
      // must not hold shutdown forever just because its abort is not honoured.
      const settledAndSaved = Promise.allSettled(settling)
        .then(() => ctx.sessionSaveChain)
        .then(() => undefined)
      const flush = Promise.race([
        settledAndSaved,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_500)
          timer.unref?.()
        }),
      ])
      return Promise.all([ctx.kernel.plugins.dispose(), flush])
        .finally(() => {
          ctx.disposeNativeTools?.()
        })
        .then(() => undefined)
    },
    currentSessionId() {
      return ctx.activeId
    },
    hasSession(sessionId) {
      return ctx.states.has(sessionId)
    },
    presentAsset(id, itemId) {
      return ctx.presentAssets.get(`${id}/${itemId}`) ?? null
    },
  }
}
