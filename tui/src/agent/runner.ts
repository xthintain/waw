import type { AgentEvent } from '../feed/events.js'

import type { RunParams, TurnSnapshot, CallToolResult, StreamBlock } from './types.js'
import { buildToolContext } from './tool-context.js'

import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'

import { compactNote, toCompactionSummary, type CompactReport } from './context.js'

import { ASK_HUMAN_TOOL, normalizeAskHumanOptions } from './tools/ask-human.js'

import { MISSING_CALL_DESCRIPTION, toolIntent, toolNote } from './tool-note.js'

import { patchDiffOf } from './patch-diff.js'

import { readableModelText } from './text-unescape.js'

import { LlmUnconfiguredError } from './llm-unconfigured.js'

import { coalesceBlocks } from './snapshot.js'
import {
  createNotice,
  noticeContextData,
  noticeMetaBlock,
  runFailureNoticeBlock,
  wasNoticeEmitted,
} from './notice.js'

import { FileEditLedger } from './file-edit-ledger.js'
import { classifyLlmFinish } from '@waw/llm-compat'

import type {
  ContinuationDecision,
  ContinuationSource,
  ToolApprovalDecision,
  TurnEndReason,
} from './pipelines.js'

import {
  QUEUED_PRIORITY_REMINDER,
  buildQueuedPrompt,
  closeStats,
  llmTurn,
  parseToolPayload,
  raceWithSignal,
  type RunnerDeps,
} from './runner-support.js'

import { SUBAGENT_CLOSING_PROMPT, SUBAGENT_ROUNDS_NUDGE } from './subagent-limits.js'

import {
  MAX_CONCURRENT_READ_TOOLS,
  isConcurrentReadOnlyTool,
  partitionToolCalls,
  runWithConcurrency,
} from './tool-batch-scheduler.js'

export { defaultItemChain, itemBlock } from './runner-support.js'
export type { RunnerDeps } from './runner-support.js'

/**
 * How many times one run may resume a stream the provider did not finish.
 *
 * These are cases the wire itself marks as unfinished (output budget, socket
 * cut, `pause_turn`), not a model choosing to stop; a small ceiling keeps a
 * persistently failing gateway from looping forever.
 */
export const MAX_STREAM_RESUMES = 3

/**
 * What each resumable wire ending asks the model next.
 *
 * Plain user text, not a protocol marker: the provider already told us the
 * turn did not finish, so the model only needs to know where it stopped.
 */
const STREAM_RESUME_PROMPTS = {
  truncated: '上一次输出因达到长度上限被截断。请从中断处继续，不要重复已经写出的内容。',
  paused: '服务端暂停了本轮（pause_turn）。请继续完成当前任务。',
  broken: '上一次流式响应在协议结束标记前中断了。请从中断处继续；如果任务已完成，直接给出结论。',
  /**
   * The model cut a tool call's arguments. Naming the tool and the shape of the
   * failure matters: the generic version of this prompt was sent four times in
   * a row to a model that kept truncating the SAME call, because nothing told
   * it which call or what was wrong (`description` is not even in that tool's
   * schema). See the /resume incident report: 13/13 dropped calls were
   * `cmd::plan::update_todo` with a long invented `description`.
   */
  incomplete: (tool?: string): string =>
    `上一轮的工具调用${tool ? `（${tool}）` : ''}参数 JSON 在字符串中间被截断，` +
    '本轮全部工具调用已丢弃、未执行。请重新发起：参数必须是完整的 JSON 对象，' +
    '只用该工具 schema 里声明的字段（不要添加 schema 之外的字段），字符串值保持简短。',
} as const

export async function* runAgent(params: RunParams, deps: RunnerDeps): AsyncIterable<AgentEvent> {
  for await (const event of runAgentInner(params, deps)) {
    const out = deps.eventOut ? deps.eventOut.run(event) : event
    if (out) yield out
  }
}

async function* runAgentInner(
  params: RunParams,
  deps: RunnerDeps,
): AsyncGenerator<AgentEvent, void> {
  const { messages } = params
  const blocks: StreamBlock[] = []
  // Active-work timing for this run (the conversation-level ledger folds these
  // via the closing block): `llmMs` = model streaming, `toolMs` = tool
  // execution (approval re-runs included, human HITL wait excluded). The
  // close block carries the sum as `durationMs` — wall time between turns is
  // never counted, the timer only runs while the agent is actually working.
  let llmMs = 0
  let toolMs = 0
  let toolCount = 0
  const runStartedAt = Date.now()
  /** The terminal round's reason, for the run-level ledger line. */
  let endReason: string | undefined
  /** Resumes already spent on a cut/short/paused stream in this run. */
  let streamResumes = 0
  // Declared outside the try so the catch can report it in the ledger.
  let rounds = 0
  const fileEdits = deps.fileEdits ?? new FileEditLedger()
  const runDeps: RunnerDeps = { ...deps, fileEdits }
  const compactAcc: { current: CompactReport | null } = { current: null }
  const hardLimit: {
    passes: number
    stalled: boolean
    warned: boolean
    stalledAtMessages?: number
  } = { passes: 0, stalled: false, warned: false }
  deps.executor.setEditLedger(fileEdits)
  // Before picture, taken before the first tool can write. A backend that
  // cannot take one (no git, another host without the transport) leaves the
  // per-call ledger as the only record, which is the previous behaviour.
  if (runDeps.workspaceChanges) await runDeps.workspaceChanges.begin()

  // Persist progress while the run is still streaming. Without this the session
  // file was written only once, in the `finally` below: a killed host lost the
  // whole turn, and a conversation whose first turn never finished had no file
  // at all (it vanished from the sidebar after a restart).
  const CHECKPOINT_MS = 3000
  // The answer being written is not in `blocks` yet (the round holds it until its
  // tool-call set is known), so it travels as the snapshot's draft. That draft is
  // the only thing a kill can still lose, and losing up to 3s of it — or all of a
  // short answer — is what made the old crash report look like "nothing was
  // generated". While there is text to protect the checkpoint runs on a shorter
  // clock; an idle stream keeps the cheaper cadence.
  const DRAFT_CHECKPOINT_MS = 1000
  /** Text `llmTurn` has streamed and not committed; read at checkpoint time. */
  const pending = { text: '' }
  let lastCheckpoint = 0
  const checkpoint = (force = false): void => {
    if (!params.onProgress) return
    const now = Date.now()
    const interval = pending.text.trim() ? DRAFT_CHECKPOINT_MS : CHECKPOINT_MS
    if (!force && now - lastCheckpoint < interval) return
    lastCheckpoint = now
    const draft = pending.text.trim()
    params.onProgress({
      messages: [...messages],
      blocks: coalesceBlocks(blocks),
      title: params.prompt.slice(0, 40),
      ...(draft ? { pendingText: draft } : {}),
    })
  }

  const flushCompactNote = function* (): Generator<AgentEvent, void> {
    const report = compactAcc.current
    if (!report) return
    compactAcc.current = null
    const limit = runDeps.getContextTokens ? runDeps.getContextTokens() : runDeps.contextTokens
    const threshold = runDeps.getCompactThreshold
      ? runDeps.getCompactThreshold()
      : (runDeps.compactThreshold ?? 0.85)
    const meta: StreamBlock = {
      kind: 'meta',
      metaKind: 'compaction',
      text: compactNote(report, limit, threshold),
      compaction: toCompactionSummary(report, {
        limitTokens: limit,
        thresholdTokens: Math.max(0, Math.floor(limit * threshold)),
      }),
    }
    blocks.push(meta)
    yield { type: 'block', block: meta }
  }

  /**
   * The run's one file-edit tally. Only a round that actually ends the run
   * calls it: a stream resume or a continuation round has not finished the
   * work, and `finish()` is a one-shot measurement.
   */
  const finalizeEditTally = async (): Promise<StreamBlock | null> => {
    const ledger = runDeps.fileEdits
    if (!ledger) return null
    // The workspace itself is the last word on what changed: it sees a shell
    // command's output file, a script's writes, a formatter. Rows replace the
    // per-call guesses for the same paths; nothing else is touched.
    const measured = runDeps.workspaceChanges ? await runDeps.workspaceChanges.finish() : []
    if (measured.length > 0) ledger.applySnapshot(measured)
    const editNote = ledger.formatMeta()
    if (!editNote) return null
    const meta: StreamBlock = {
      kind: 'meta',
      metaKind: 'file-edits',
      text: editNote,
      // The same rows in a form a structured client can draw: `text` is the
      // CLI's list, and parsing it back would re-break on paths with spaces.
      files: ledger.entries().map(({ path, added, removed, unknown }) => ({
        path,
        added,
        removed,
        ...(unknown ? { unknown: true } : {}),
      })),
    }
    ledger.clear()
    return meta
  }

  try {
    yield { type: 'state', state: 'run' }
    // The user block is owned by the frontend (rendered optimistically on
    // submit); keep it in the persistence list but do NOT re-yield it, or the
    // stream shows the prompt twice.
    if (!params.suppressUserTurn) {
      const attachments = params.attachments ?? []
      blocks.push({
        kind: 'user',
        // What the reader typed. A slash expansion names the turn by the
        // command; the model still receives the full instruction below.
        text: params.displayPrompt ?? params.prompt,
        ...(attachments.length > 0
          ? {
              attachments: attachments.map((a) => ({
                name: a.filename,
                size: a.size,
                contentType: a.contentType,
              })),
            }
          : {}),
      })
      // The attachment mechanism builds this through `inputEnrich`; without it
      // (switched off, or no attachments) the model gets the typed text alone.
      messages.push({
        role: 'user',
        content: params.userContent ?? params.prompt,
      })
    }
    yield { type: 'block', block: { kind: 'open', label: 'agent' } }
    // Write the conversation (and this user turn) before the model call, so an
    // interrupted first run still leaves a resumable session behind.
    checkpoint(true)

    // One round = one model turn plus the tools it asked for. A subagent passes
    // `maxRounds` so a runaway child stops after a bounded amount of work; the
    // main conversation leaves it unset and keeps the old behaviour.
    const maxRounds =
      typeof params.maxRounds === 'number' && params.maxRounds > 0
        ? Math.floor(params.maxRounds)
        : undefined
    // Pursuit's web counterpart decides once per completed RUN, when the model
    // has stopped: `iteration` counts the nudges it has injected, and
    // `roundToolCalls` accumulates work since the last nudge. This loop asks the
    // seam every round instead, so it has to carry those same two counters —
    // deriving iteration from `round` made every zero-tool round after the first
    // look like an idle model and ended active plans mid-todo.
    let pursuitIteration = 0
    let toolCallsSinceIteration = 0
    // A capped run is cut mid-work, not finished by the model. Warn once before
    // the cap, and at the cap ask again with the tools removed — otherwise the
    // "no prose on a tool-calling turn" contract leaves the caller with nothing
    // (see subagent-limits.ts).
    let roundsNudged = false

    for (;;) {
      if (params.signal.aborted) throw new Error('aborted')
      rounds += 1
      // Two rounds left, counting this one: the child can still do a final
      // check and then write its summary, instead of discovering the cap when
      // the tools are already gone.
      if (!roundsNudged && maxRounds !== undefined && rounds > 1 && maxRounds - rounds === 1) {
        roundsNudged = true
        messages.push({ role: 'user', content: SUBAGENT_ROUNDS_NUDGE })
        checkpoint(true)
      }
      // Drain queued interjections: batch consecutive user messages and inject
      // them (plus a priority reminder) into the conversation so the model
      // answers them within this run. Blocks are recorded for persistence but
      // NOT re-emitted — the frontend rendered them optimistically on submit.
      const drained = params.actionQueue?.dequeue() ?? []
      if (drained.length > 0) {
        messages.push({ role: 'user', content: buildQueuedPrompt(drained) })
        messages.push({ role: 'user', content: QUEUED_PRIORITY_REMINDER })
        // The queued turn's files travel with it: the block keeps names/sizes
        // (history never stores bytes), and `buildQueuedPrompt` already folded
        // the images into the message above. Dropping them here is what made a
        // queued screenshot vanish from the transcript after a reload.
        blocks.push(
          ...drained.map((q) => {
            const files = q.attachments ?? []
            return {
              kind: 'user' as const,
              text: q.text,
              ...(files.length > 0
                ? {
                    attachments: files.map((a) => ({
                      name: a.filename,
                      size: a.size,
                      contentType: a.contentType,
                    })),
                  }
                : {}),
            }
          }),
        )
        checkpoint(true)
      }

      // Runtime notices (a parallel child finished, a claim was preempted) are
      // NOT user requests: they enter as plain messages with no "排队请求"
      // wrapper, and produce no user block (the parent already has a card).
      const notices = params.notices?.splice(0) ?? []
      if (notices.length > 0) {
        for (const notice of notices) messages.push({ role: 'user', content: notice })
        checkpoint(true)
      }

      // The turn-start seam. A stage may append a reminder, a wake message or a
      // plan step to the history before the model sees it. A returned array is
      // SPLICED into the run's array rather than replacing the reference: the
      // feed, the checkpoint and the caller all hold that same array.
      if (runDeps.turnStart) {
        const before = messages.length
        // A stage may read durable state (the plan snapshot) before deciding
        // what to inject; the chain is awaited so those reads can finish.
        const start = await runDeps.turnStart.run({
          round: rounds,
          messages,
          ...(runDeps.systemPrompt ? { systemPrompt: runDeps.systemPrompt } : {}),
          ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        })
        if (start.messages !== messages) {
          messages.splice(0, messages.length, ...start.messages)
        }
        // Persist an injected message now: a stage that woke the agent has
        // changed the conversation, and losing it on a crash would make the
        // resumed run unlike the one the model actually saw.
        if (messages.length !== before) checkpoint(true)
      }

      const llmStart = Date.now()
      const turn = yield* llmTurn(
        runDeps,
        messages,
        params,
        blocks,
        compactAcc,
        hardLimit,
        checkpoint,
        pending,
      )
      const calls = turn.calls
      // The reasoning behind this turn's calls rides on each tool block — the
      // only carrier on this transport, same as `hooks`.
      const beat = turn.thinking
        ? {
            thinking: turn.thinking,
            ...(turn.thinkingMs !== undefined ? { thinkingMs: turn.thinkingMs } : {}),
          }
        : {}
      llmMs += Date.now() - llmStart
      // The model turn (text/thinking) is complete: persist before tool work.
      checkpoint(true)

      // What the provider's own terminator says. Each wire reports its stop
      // reason (Anthropic `stop_reason`, chat `finish_reason`, Responses
      // `status`), and `end: 'eof'` means the socket closed before the
      // protocol's terminator. No marker is involved: the SDK contract is the
      // contract. A cut or budget-short answer is RESUMED; a normal end is not.
      const finishClass = classifyLlmFinish(turn.finish, { sawToolCalls: calls.length > 0 })
      const resumable =
        calls.length === 0 &&
        (finishClass === 'truncated' ||
          finishClass === 'paused' ||
          finishClass === 'broken' ||
          finishClass === 'incomplete')
      const streamResume = resumable && streamResumes < MAX_STREAM_RESUMES
      if (streamResume) streamResumes += 1
      // The budget is spent and the provider STILL has not produced a usable
      // tool call. Without this the plan/goal continuation gets another turn of
      // "the model only wrote text" and stops with its own polite nudge, which
      // reads as a plan problem. Say what actually happened instead.
      const incompleteExhausted =
        finishClass === 'incomplete' && calls.length === 0 && !streamResume

      // The continuation seam decides what happens after this round. It runs on
      // EVERY round (pursuit injects its nudge after a working round too), but a
      // "stop" only takes effect on a round with no tool calls: stopping with
      // `tool_calls` pending would leave the assistant message without matching
      // tool results, which the wire protocol rejects. The default terminal is
      // the pre-module rule — keep going when there is tool work or a queue.
      const queued = params.actionQueue?.hasMore() ?? false
      // A resumable wire ending takes precedence over goal/plan: the turn never
      // finished, so there is nothing to pursue yet. The ordinary stop rule
      // still applies once the resume budget is spent.
      if (incompleteExhausted) {
        const text =
          `上游连续 ${MAX_STREAM_RESUMES + 1} 次返回了不完整的工具调用` +
          (turn.finish?.incompleteTool ? `（${turn.finish.incompleteTool}）` : '') +
          '，已停止本轮。这不是计划状态的问题：请检查模型/provider，或换一个模型再试。'
        const note: StreamBlock = noticeMetaBlock(
          createNotice({
            kind: 'tool-loop',
            severity: 'error',
            title: '工具调用不完整',
            final: true,
            data: {
              stage: 'tools',
              error: text,
              action: 'regenerate',
              ...(turn.finish?.incompleteTool ? { reason: turn.finish.incompleteTool } : {}),
            },
          }),
          text,
        )
        blocks.push(note)
        yield { type: 'block', block: note }
        checkpoint(true)
      }

      let continuation: ContinuationDecision = streamResume
        ? {
            continue: true,
            inject:
              finishClass === 'truncated'
                ? STREAM_RESUME_PROMPTS.truncated
                : finishClass === 'paused'
                  ? STREAM_RESUME_PROMPTS.paused
                  : finishClass === 'incomplete'
                    ? STREAM_RESUME_PROMPTS.incomplete(turn.finish?.incompleteTool)
                    : STREAM_RESUME_PROMPTS.broken,
          }
        : runDeps.continuation
          ? await runDeps.continuation.run({
              round: rounds,
              toolCalls: calls.length,
              queued,
              iteration: pursuitIteration,
              // The tools this round asked for have not run yet, but they are the
              // work the next decision looks back on.
              iterationToolCalls: toolCallsSinceIteration + calls.length,
              ...(params.sessionId ? { sessionId: params.sessionId } : {}),
            })
          : { continue: calls.length > 0 || queued }
      // The run has already said why it is stopping; no mechanism may talk it
      // into another round of the same malformed call.
      if (incompleteExhausted) continuation = { continue: false }
      const continuationSource: ContinuationSource =
        continuation.source ?? (continuation.continue ? 'continue' : 'stop')
      // Why this round ended. A wire-level interruption keeps its own name so a
      // later "the agent went quiet" is diagnosable from the ledger; a normal
      // provider end (`end_turn` / `stop` / `completed`) is `end_turn`, and
      // `no_tool_calls` remains the fallback for a gateway that sent no finish
      // item at all.
      const wireReason: TurnEndReason | undefined =
        finishClass === 'truncated'
          ? 'truncated'
          : finishClass === 'paused'
            ? 'paused'
            : finishClass === 'broken'
              ? 'stream_broken'
              : finishClass === 'blocked'
                ? 'blocked'
                : finishClass === 'incomplete'
                  ? 'incomplete_tool_call'
                  : undefined
      const roundReason: TurnEndReason =
        calls.length > 0
          ? 'tool_calls'
          : wireReason
            ? wireReason
            : continuation.inject
              ? 'continuation'
              : queued
                ? 'queued'
                : continuation.continue
                  ? 'continue'
                  : turn.finish
                    ? 'end_turn'
                    : 'no_tool_calls'

      // The round's own text waits for its place: before the tools it called,
      // or (on the round that ends the run) after the file-edit tally.
      const terminalRound = calls.length === 0 && !continuation.continue && !continuation.inject
      if (!terminalRound) {
        for (const b of turn.held) {
          blocks.push(b)
          yield { type: 'block', block: b }
        }
      }

      // Resolve approval policy once per call so read-only calls that can run
      // without human prompts are batched concurrently, while writes, shell,
      // ask_human, and gated calls act as ordered serial barriers.
      const preparedCalls = calls.map((tc) => {
        const intent = toolIntent(tc.args)
        const note = toolNote(tc.tool, tc.args)
        const diffInfo = patchDiffOf(tc.tool, tc.args)
        const definition = runDeps.executor.definitionOf?.(tc.tool)
        const policy: ToolApprovalDecision =
          tc.tool === ASK_HUMAN_TOOL || !intent
            ? 'detect'
            : params.autoApproveTools
              ? 'allow'
              : runDeps.toolApproval
                ? runDeps.toolApproval.run({ tool: tc.tool, args: tc.args, callId: tc.callId })
                : 'detect'
        const parallelSafe =
          tc.tool !== ASK_HUMAN_TOOL &&
          Boolean(intent) &&
          policy !== 'ask' &&
          policy !== 'deny' &&
          isConcurrentReadOnlyTool(tc.tool, definition)
        return { tc, intent, note, diffInfo, policy, parallelSafe }
      })

      const batches = partitionToolCalls(preparedCalls, (entry) => entry.parallelSafe)

      const resolveApproval = async function* (
        tc: (typeof calls)[number],
        raw: CallToolResult,
        policy: ToolApprovalDecision,
        ctx: ReturnType<typeof buildToolContext>,
      ): AsyncGenerator<AgentEvent, { result: CallToolResult; hitlMs: number }> {
        let hitlMs = 0
        const approval = detectToolApproval(tc.callId, parseToolPayload(raw))
        const mustConfirm = approval?.confirmOnly === true
        const noConfirmChannel =
          mustConfirm && (policy === 'allow' || runDeps.hitl?.required() === false)
        const skipPrompt =
          approval !== null &&
          !mustConfirm &&
          (policy === 'allow' || (policy === 'detect' && runDeps.hitl?.required() === false))
        const needsPrompt =
          policy === 'ask' || (approval !== null && !skipPrompt && policy !== 'allow')
        if (policy === 'deny') {
          return {
            result: deniedApprovalResult(approval?.denyText ?? `已按策略拒绝执行工具 ${tc.tool}`),
            hitlMs,
          }
        }
        if (noConfirmChannel) {
          return {
            result: deniedApprovalResult(
              `工具 ${tc.tool} 需要用户确认，但当前没有可用的确认通道（HITL 已关闭或无人值守运行），已取消。`,
            ),
            hitlMs,
          }
        }
        if (skipPrompt) {
          // With the HITL module OFF there is no gate — re-issue with retryCtx.
          const retried = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
            ...ctx,
            ...(approval?.retryCtx ?? {}),
          })
          return { result: retried, hitlMs }
        }
        if (needsPrompt) {
          const id = approval?.hitl.id ?? `hitl-${tc.callId}`
          const prompt = approval?.hitl.prompt ?? `允许执行工具 ${tc.tool}？`
          const answerPromise = params.onHtl(id, prompt)
          checkpoint(true)
          yield {
            type: 'hitl',
            id,
            callId: tc.callId,
            kind: approval?.hitl.kind ?? 'tool_approval',
            prompt,
            ...(approval?.hitl.shell ? { shell: approval.hitl.shell } : {}),
          }
          const hitlStart = Date.now()
          const answer = await raceWithSignal(answerPromise, params.signal)
          hitlMs += Date.now() - hitlStart
          yield { type: 'hitlDone', id }
          if (parseHtlAnswer(answer)) {
            const retried = await runDeps.executor.call(
              tc.tool,
              tc.args as Record<string, unknown>,
              {
                ...ctx,
                ...(approval?.retryCtx ?? {}),
              },
            )
            return { result: retried, hitlMs }
          }
          return {
            result: deniedApprovalResult(approval?.denyText ?? `已拒绝执行工具 ${tc.tool}`),
            hitlMs,
          }
        }
        return { result: raw, hitlMs }
      }

      const emitDoneBlock = function* (
        entry: (typeof preparedCalls)[number],
        result: CallToolResult,
        durationMs: number,
      ): Generator<AgentEvent, void> {
        const out = result.content
          .map((c) => ('text' in c ? c.text : JSON.stringify(c.json)))
          .join('\n')
        const isErr = result.isError === true
        const toolBlock: StreamBlock = {
          kind: 'tool',
          name: entry.tc.tool,
          status: isErr ? 'err' : 'done',
          callId: entry.tc.callId,
          durationMs,
          ...(entry.note ? { note: entry.note } : {}),
          ...(entry.intent ? { intent: entry.intent } : {}),
          output: out,
          ...beat,
          ...entry.diffInfo,
          ...(result.hooks?.length ? { hooks: result.hooks } : {}),
          ...(result.task?.id ? { taskId: result.task.id } : {}),
        }
        blocks.push(toolBlock)
        yield { type: 'block', block: toolBlock }
        messages.push({ role: 'tool', tool_call_id: entry.tc.callId, content: out })
      }

      for (const batch of batches) {
        if (batch.mode === 'parallel') {
          const items = batch.calls.map((entry) => {
            toolCount++
            const runBlock: StreamBlock = {
              kind: 'tool',
              name: entry.tc.tool,
              status: 'run',
              callId: entry.tc.callId,
              ...(entry.note ? { note: entry.note } : {}),
              ...(entry.intent ? { intent: entry.intent } : {}),
              ...beat,
              ...entry.diffInfo,
            }
            const ctx = buildToolContext({
              ...(params.sessionId ? { sessionId: params.sessionId } : {}),
              ...(params.origin ? { origin: params.origin } : {}),
              signal: params.signal,
              runWorkspaceRoot: runDeps.workspaceRoot,
              ...(runDeps.surface ? { surface: runDeps.surface } : {}),
              ...(runDeps.onSessionTitle ? { onSessionTitle: runDeps.onSessionTitle } : {}),
            })
            return { entry, runBlock, ctx }
          })
          for (const item of items) {
            blocks.push(item.runBlock)
            yield { type: 'block', block: item.runBlock }
          }

          const batchStart = Date.now()
          const settled = await runWithConcurrency(
            items,
            MAX_CONCURRENT_READ_TOOLS,
            params.signal,
            async (item) => {
              const started = Date.now()
              const raw = await runDeps.executor.call(
                item.entry.tc.tool,
                item.entry.tc.args as Record<string, unknown>,
                item.ctx,
              )
              return { raw, elapsedMs: Math.max(0, Date.now() - started) }
            },
          )
          toolMs += Math.max(0, Date.now() - batchStart)
          if (params.signal.aborted) throw new Error('aborted')

          for (let i = 0; i < items.length; i += 1) {
            const item = items[i]!
            const outcome = settled[i]
            if (!outcome) throw new Error('aborted')
            const approvalStart = Date.now()
            const { result, hitlMs } = yield* resolveApproval(
              item.entry.tc,
              outcome.raw,
              item.entry.policy,
              item.ctx,
            )
            const extraMs = Math.max(0, Date.now() - approvalStart - hitlMs)
            if (extraMs > 0) toolMs += extraMs
            yield* emitDoneBlock(item.entry, result, outcome.elapsedMs + extraMs)
            if (params.signal.aborted) throw new Error('aborted')
          }
          checkpoint()
          continue
        }

        const entry = batch.call
        const { tc, intent, note, diffInfo, policy } = entry
        toolCount++
        if (!intent) {
          const toolBlock: StreamBlock = {
            kind: 'tool',
            name: tc.tool,
            status: 'err',
            callId: tc.callId,
            durationMs: 0,
            ...(note ? { note } : {}),
            ...beat,
            output: MISSING_CALL_DESCRIPTION,
          }
          blocks.push(toolBlock)
          yield { type: 'block', block: toolBlock }
          messages.push({
            role: 'tool',
            tool_call_id: tc.callId,
            content: MISSING_CALL_DESCRIPTION,
          })
          checkpoint()
          continue
        }
        // Announce start so desktop/TUI can show every in-flight tool.
        const runBlock: StreamBlock = {
          kind: 'tool',
          name: tc.tool,
          status: 'run',
          callId: tc.callId,
          ...(note ? { note } : {}),
          intent,
          ...beat,
          ...diffInfo,
        }
        blocks.push(runBlock)
        yield { type: 'block', block: runBlock }

        const ctx = buildToolContext({
          ...(params.sessionId ? { sessionId: params.sessionId } : {}),
          ...(params.origin ? { origin: params.origin } : {}),
          signal: params.signal,
          runWorkspaceRoot: runDeps.workspaceRoot,
          ...(runDeps.surface ? { surface: runDeps.surface } : {}),
          ...(runDeps.onSessionTitle ? { onSessionTitle: runDeps.onSessionTitle } : {}),
        })
        let result: CallToolResult
        const toolStart = Date.now()
        let hitlMs = 0

        if (tc.tool === ASK_HUMAN_TOOL) {
          const askArgs = tc.args as Record<string, unknown>
          const q = readableModelText(String(askArgs.prompt ?? askArgs.question ?? ''))
          if (params.autoApproveTools) {
            result = {
              content: [
                {
                  type: 'text',
                  text: 'this run has no human available: decide yourself and continue without asking',
                },
              ],
            }
          } else if (deps.hitl?.required() === false) {
            result = {
              content: [
                { type: 'text', text: 'hitl module is off: no human is available to answer' },
              ],
            }
          } else {
            const id = `hitl-${tc.callId}`
            const options = normalizeAskHumanOptions(askArgs.options)
            const answerPromise = params.onHtl(id, q, options.length ? options : undefined)
            checkpoint(true)
            yield {
              type: 'hitl',
              id,
              callId: tc.callId,
              kind: 'ask_human',
              prompt: q,
              ...(options.length ? { options } : {}),
            }
            const hitlStart = Date.now()
            const answer = await raceWithSignal(answerPromise, params.signal)
            hitlMs += Date.now() - hitlStart
            yield { type: 'hitlDone', id }
            result = { content: [{ type: 'text', text: answer }] }
          }
        } else {
          const raw = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, ctx)
          const resolved = yield* resolveApproval(tc, raw, policy, ctx)
          result = resolved.result
          hitlMs += resolved.hitlMs
        }
        const elapsed = Math.max(0, Date.now() - toolStart - hitlMs)
        toolMs += elapsed

        yield* emitDoneBlock(entry, result, elapsed)
        // Throttle intermediate checkpoints during a multi-tool burst; force
        // after HITL waits and once after the whole turn's tool batch settles.
        checkpoint(hitlMs > 0)
        // The tool process has already been killed. Stop this run before the
        // next tool or the next model turn.
        if (params.signal.aborted) throw new Error('aborted')
      }
      if (calls.length > 0) checkpoint(true)

      // The tools above are now part of the work the next continuation sees.
      toolCallsSinceIteration += calls.length
      // A working round ends the interruption streak: the resume budget bounds
      // consecutive cut streams, not the whole life of a long run.
      if (calls.length > 0) streamResumes = 0

      // Injection happens AFTER tool results are in the history: a user message
      // between an assistant `tool_calls` message and its results would break
      // the wire protocol. This is also where pursuit asks for another round.
      if (continuation.inject) {
        messages.push({ role: 'user', content: continuation.inject })
        // A new pursuit iteration starts here, exactly as web starts a fresh
        // runner pass after its decision: its tool calls are counted from zero.
        pursuitIteration += 1
        toolCallsSinceIteration = 0
        checkpoint(true)
      }
      // One model turn is over, tools and all. Observational by contract: the
      // seam cannot change the transcript (that is `turnStart`'s and
      // `continuation`'s job), so memory/plan/title/observability stages can
      // hook here without a way to corrupt the run.
      //
      // The TERMINAL round is journaled too. It used to be skipped because the
      // break ran first, which made the ledger look like the run died after its
      // last tool call — the opposite of what happened.
      runDeps.turnEnd?.run({
        round: rounds,
        messages,
        text: turn.text,
        toolCalls: calls.length,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        reason: roundReason,
        continuation: continuationSource,
        ...(turn.usage ? { usage: turn.usage } : {}),
        ...(turn.finish ? { finish: turn.finish } : {}),
      })

      // Stop only when the model produced nothing to execute, nothing was queued
      // mid-turn, and no stage asked for another turn.
      if (terminalRound) {
        // The tally goes before the answer: measure once, here, where the run
        // really ends. (A resume/continuation round keeps it for its successor.)
        const editMeta = await finalizeEditTally()
        if (editMeta) {
          blocks.push(editMeta)
          checkpoint(true)
          yield { type: 'block', block: editMeta }
        }
        for (const b of turn.held) {
          blocks.push(b)
          yield { type: 'block', block: b }
        }
        // A mechanism may have declined to continue a task that is still open.
        // Say so before closing: "plan still active, run ended" with no word
        // reads as a crash. Persisted like any other block, so a reload keeps it.
        if (continuation.notice) {
          const notice: StreamBlock = noticeMetaBlock(
            createNotice({
              kind: 'continuation',
              severity: 'info',
              title: '任务继续提示',
              data: {
                ...(continuation.source ? { source: continuation.source } : {}),
                ...noticeContextData(runDeps.noticeContext),
              },
            }),
            continuation.notice,
          )
          blocks.push(notice)
          checkpoint(true)
          yield { type: 'block', block: notice }
        }
        endReason = roundReason
        break
      }

      if (maxRounds !== undefined && rounds >= maxRounds) {
        endReason = 'max_rounds'
        const notice: StreamBlock = noticeMetaBlock(
          createNotice({
            kind: 'tool-loop',
            severity: 'warn',
            title: '达到最大模型轮数',
            data: { stage: 'rounds', ...noticeContextData(runDeps.noticeContext) },
          }),
          `已达到本次运行的最大模型轮数（${maxRounds}）：工具已关闭，正在用已有信息收尾`,
        )
        blocks.push(notice)
        checkpoint(true)
        yield { type: 'block', block: notice }
        // The contract says a tool-calling turn carries no prose, so every
        // round up to here produced none. Ask once more with no tools at all:
        // with them gone the only thing left to produce is the answer, which
        // is what the caller was missing when the cap was a hard stop.
        if (!params.signal.aborted) {
          messages.push({ role: 'user', content: SUBAGENT_CLOSING_PROMPT })
          checkpoint(true)
          const closing = yield* llmTurn(
            runDeps,
            messages,
            { ...params, tools: () => [] },
            blocks,
            compactAcc,
            hardLimit,
            checkpoint,
            pending,
          )
          const editMeta = await finalizeEditTally()
          if (editMeta) {
            blocks.push(editMeta)
            checkpoint(true)
            yield { type: 'block', block: editMeta }
          }
          for (const b of closing.held) {
            blocks.push(b)
            yield { type: 'block', block: b }
          }
        }
        break
      }
    }

    runDeps.runEnd?.run({
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      rounds,
      toolCalls: toolCount,
      durationMs: Date.now() - runStartedAt,
      outcome: 'done',
      ...(endReason ? { reason: endReason } : {}),
    })

    // Safety net: a run that never reached a final (no-tool) turn still owes
    // the folded compact notice (e.g. abort right after tools).
    yield* flushCompactNote()
    yield {
      type: 'block',
      block: { kind: 'close', stats: closeStats(llmMs, toolMs, toolCount) },
    }
    yield { type: 'state', state: 'done', ...(endReason ? { reason: endReason } : {}) }
  } catch (err) {
    // Never swallow the reason: "run failed" alone hides protocol/endpoint
    // problems (e.g. a gateway answering in the wrong wire protocol looks like an
    // empty answer). The old 200-char cap cut provider error bodies mid-JSON, so
    // the user could not see the status code and the endpoint's explanation.
    // Keep a generous ceiling only as a guard against a pathological multi-MB
    // response, and mark it when it actually applies.
    const reason = err instanceof Error ? err.message : String(err)
    runDeps.runEnd?.run({
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      rounds,
      toolCalls: toolCount,
      durationMs: Date.now() - runStartedAt,
      outcome: params.signal.aborted ? 'aborted' : 'error',
      error: reason,
    })
    const ERROR_TEXT_LIMIT = 8_000
    const detail =
      reason.length > ERROR_TEXT_LIMIT
        ? `${reason.slice(0, ERROR_TEXT_LIMIT)}\n…（错误信息过长，已截断；完整内容见日志）`
        : reason
    const aborted = params.signal.aborted
    const retryAlreadyFinal = !aborted && wasNoticeEmitted(err)
    if (!retryAlreadyFinal) {
      yield {
        type: 'block',
        block: runFailureNoticeBlock({
          aborted,
          unconfigured: err instanceof LlmUnconfiguredError,
          reason,
          detail,
          context: runDeps.noticeContext,
        }),
      }
    }
    yield* flushCompactNote()
    // The frame still closes on error/abort so the divider rail ends cleanly
    // and the ledger gets the active time spent before the failure.
    yield {
      type: 'block',
      block: { kind: 'close', label: 'failed', stats: closeStats(llmMs, toolMs, toolCount) },
    }
    yield { type: 'state', state: 'err' }
    void err
  } finally {
    // The live stream keeps its per-delta blocks (the renderer merges them as it
    // draws), but what reaches the SESSION FILE is the coalesced transcript —
    // otherwise every save writes one block per token.
    const snap: TurnSnapshot = {
      messages,
      blocks: coalesceBlocks(blocks),
      title: params.prompt.slice(0, 40),
    }
    params.onTurnEnd?.(snap)
    deps.executor.setEditLedger(null)
  }
}
