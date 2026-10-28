// agent/runner.ts — the single async-generator main loop.
import type { AgentEvent } from '../feed/events.js'
import type {
  RunParams,
  TurnSnapshot,
  ToolContext,
  CallToolResult,
  StreamBlock,
  ToolSurfaceView,
} from './types.js'
import type { LlmStreamItem, LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'
import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'
import {
  compactNote,
  compactToTarget,
  mergeCompactReports,
  tokenCount,
  type CompactReport,
} from './context.js'
import {
  applyModelSummary,
  compressContextExtractively,
  HARD_LIMIT_RATIO,
  type ContextSummaryPort,
} from './context-summary.js'
import type { ToolExecutor } from './tool-executor.js'
import { ASK_HUMAN_TOOL } from './tools/ask-human.js'
import { MISSING_CALL_DESCRIPTION, toolIntent, toolNote } from './tool-note.js'
import { coalesceBlocks } from './snapshot.js'
import type { QueuedUserInput } from './action-queue.js'
import { fmtMs } from '../lib/format.js'
import { createChain, type Chain } from '../core/chain.js'
import type { CompactionConnector, HitlConnector } from '../core/connectors.js'
import { FileEditLedger } from './file-edit-ledger.js'
import type {
  CompactionInput,
  ContinuationDecision,
  ContinuationInput,
  ToolApprovalDecision,
  ToolApprovalInput,
  TurnEndInput,
  TurnStartInput,
} from './pipelines.js'

/**
 * Text length at which a single-frame stream is worth calling out: below this
 * a one-shot reply ("在的") is normal and saying anything would be noise.
 */
const NON_STREAM_MIN_CHARS = 40

/** Merge a batch of queued user messages into one prompt, numbered in order. */
function buildQueuedPrompt(users: QueuedUserInput[]): string {
  const parts = users.map((u, i) => `[排队请求 ${i + 1}] ${u.text}`)
  return `用户在对话进行中追加了以下排队请求，请一并处理（数量：${users.length}）：\n${parts.join('\n')}`
}

/** Priority contract: the model should honor P1/P2/P3 (or judge itself). */
const QUEUED_PRIORITY_REMINDER = `（系统提示）以下是用户在运行期间追加的排队请求。请：
1. 识别每条请求的优先级：用户若明确标注 P1/P2/P3，按标注执行（数字越小优先级越高）；未标注时由你自主判断。
2. 这些请求不分先后顺序，请按优先级从高到低一并处理，不要遗漏任何一条。
3. 处理时以当前对话上下文为准，把它们作为追加到当前任务中的新指令看待。`

/** Close-of-run stats carried on the `close` block for the frontend ledger. */
function closeStats(
  llmMs: number,
  toolMs: number,
  toolCount: number,
): { durationMs: number; llmMs: number; toolMs: number; toolCount: number } {
  // Active work only: the total is the sum of the measured phases (model
  // streaming + tool execution), so HITL waits for a human never inflate the
  // runtime ledger.
  return { durationMs: llmMs + toolMs, llmMs, toolMs, toolCount }
}

export interface RunnerDeps {
  llm: LlmProvider
  executor: ToolExecutor
  workspaceRoot: string
  /** The run's advertise surface, so shell::disable/enable affect the next turn. */
  surface?: ToolSurfaceView
  /** Rename the conversation this run belongs to (its own sink, not the active one). */
  onSessionTitle?: (title: string) => void
  systemPrompt?: string
  contextTokens: number
  /** Compact automatically before a turn when the context is over the threshold. */
  autoCompact?: boolean
  /** The fraction of the budget that triggers it. */
  compactThreshold?: number
  /**
   * Compaction as a CAPABILITY, rather than a pair of settings frozen at boot.
   *
   * `autoCompact` says whether to compact but cannot say whether the capability
   * is there: it is read once at composition time, so a module switched off later
   * never reaches this loop. The connector is asked PER TURN instead, and returns
   * null when compaction is off — the same "send them as they are" answer this
   * code already handles for "under the threshold".
   *
   * When present it wins over `autoCompact`, which stays for callers that predate
   * the module system.
   */
  compaction?: CompactionConnector<LlmMessage>
  /**
   * `summary` — the web-agent-style pass: a background model summary is applied
   * between runs, and only the 90% hard limit runs inside a turn.
   * `extractive` — the legacy per-turn tool-body trim, used when no key/provider
   * is available (stub) or when the capability has no summary implementation.
   */
  compactionMode?: 'summary' | 'extractive'
  /** A completed background summary, consumed at most once. */
  contextSummary?: ContextSummaryPort
  /** Fraction of the window that forces a synchronous pass (default 0.9). */
  hardLimitThreshold?: number
  /** True when the history entering this run is already summarized. */
  compressedAtStart?: boolean
  /**
   * The approval gate, as a capability.
   *
   * `required()` false means the gate is OFF. That is NOT the same as "ask and
   * ignore the answer": the tool has already returned "approval required", so the
   * call is re-issued with the retry context — the same path the approval would
   * have taken, without the asking. Skipping the prompt alone would leave the
   * command refused with nobody able to allow it.
   *
   * Absent means the gate is ON: a caller that predates the module system keeps
   * the safe behaviour rather than silently losing it.
   */
  hitl?: HitlConnector
  /**
   * The pluggable stage between the LLM's stream and the UI.
   *
   * `itemBlock` used to be called directly here, which made "what a stream item
   * becomes" a fixed property of the runner. Handing in a chain instead lets a
   * stage sit BEFORE the block is made (dropping a frame, rewriting its text) or
   * AFTER (annotating what the block carries) — and, because the default chain
   * holds exactly `itemBlock` and nothing else, a session with no plugins runs
   * the identical code path it did before.
   */
  itemToBlock?: Chain<LlmStreamItem, StreamBlock | null>
  /**
   * Run-scoped file-edit ledger. When set, successful writes are tallied by the
   * executor and emitted as a meta block immediately before the final assistant
   * note (the three-part end-of-turn summary).
   */
  fileEdits?: FileEditLedger
  /**
   * The lifecycle seams, all optional so a caller that predates them keeps the
   * old behaviour. Each is an identity chain when the composition supplies it
   * with nothing inserted; omitting one means "no policy of this kind", which the
   * loop resolves to exactly the behaviour it had.
   */
  turnStart?: Chain<TurnStartInput, TurnStartInput>
  /**
   * Approval policy. `detect` (the default) keeps the executor's own marker
   * rule; `allow` / `deny` / `ask` overrule it. A stage may therefore approve a
   * whole class of calls — or forbid one — without touching the tool.
   */
  toolApproval?: Chain<ToolApprovalInput, ToolApprovalDecision>
  /** Compaction policy. Default: hard when the hard limit is crossed, else soft. */
  compactionPolicy?: Chain<CompactionInput, 'skip' | 'soft' | 'hard'>
  /** Observational turn-end hook (memory, plan progress, title, telemetry). */
  turnEnd?: Chain<TurnEndInput, void>
  /**
   * Whether the loop continues after a turn, and what it injects to do so.
   * A stage may return a Promise (pursuit reads the session's goal/plan from
   * disk); the loop awaits it. The default terminal stays synchronous.
   */
  continuation?: Chain<ContinuationInput, ContinuationDecision | Promise<ContinuationDecision>>
  /** The event outlet: a stage may rewrite or drop a frame on its way out. */
  eventOut?: Chain<AgentEvent, AgentEvent | null>
}

interface PendingToolCall {
  tool: string
  args: unknown
  callId: string
}

/**
 * The default stage: a stream item becomes a block, or nothing.
 *
 * Exported because it is the chain's terminal for every session that does not
 * replace it — a caller building a chain needs the same function the runner
 * would have used, not a copy of it.
 */
export function itemBlock(item: LlmStreamItem): StreamBlock | null {
  if (item.type === 'text') return { kind: 'text', text: item.text }
  if (item.type === 'thinking') return { kind: 'thinking', text: item.text }
  return null
}

/** The chain a run gets when its caller supplies none: just `itemBlock`. */
export function defaultItemChain(): Chain<LlmStreamItem, StreamBlock | null> {
  return createChain(itemBlock)
}

/** Reconstruct the `arguments` string for an assistant tool_call without double-encoding. */
function toolArgsString(args: unknown): string {
  if (typeof args === 'string') return args
  if (args && typeof args === 'object' && '_raw' in args && typeof args._raw === 'string') {
    return args._raw
  }
  return JSON.stringify(args ?? {})
}

/**
 * One LLM turn: stream items into blocks (recorded for the snapshot) + collect
 * tool calls, then push an `assistant` message capturing the turn so
 * `prepareMessagesForWire` can match each tool result to its producing call.
 */
async function* llmTurn(
  deps: RunnerDeps,
  messages: LlmMessage[],
  params: RunParams,
  blocks: StreamBlock[],
  /** Run-scoped accumulator: many LLM rounds must not spam one meta line each. */
  compactAcc: { current: CompactReport | null },
  /** Run-scoped hard-limit guard: at most a few passes per run. */
  hardLimit: { passes: number; stalled: boolean; warned: boolean },
  /** Throttled persistence checkpoint (time-based inside the stream loop). */
  checkpoint: (force?: boolean) => void,
): AsyncGenerator<AgentEvent, { calls: PendingToolCall[]; text: string }> {
  const limit = deps.contextTokens
  const threshold = deps.compactThreshold ?? 0.85
  const thresholdTokens = Math.max(0, Math.floor(limit * threshold))
  const hardAt = Math.floor(limit * (deps.hardLimitThreshold ?? HARD_LIMIT_RATIO))
  // Two switches, both must be on: the user's config (`autoCompact`) and the
  // module registry (the panel can turn compaction off mid-session). Reading the
  // connector alone made `autoCompact:false` a no-op whenever the module existed.
  const enabled = deps.autoCompact !== false && (deps.compaction ? deps.compaction.enabled() : true)
  let used = tokenCount(messages)
  let compressedThisTurn = false

  // The POLICY seam. Eligibility is computed here from the hard guards; the
  // chain decides which eligible pass actually runs, so a plugin can defer or
  // downgrade compaction without re-implementing the thresholds. The guards stay
  // in the calls below: a stage that says `hard` when it is not eligible must not
  // be able to loop the hard pass forever.
  const hardEligible =
    enabled && limit > 0 && used > hardAt && !hardLimit.stalled && hardLimit.passes < 3
  const softEligible = enabled && deps.compactionMode !== 'summary'
  const policy = deps.compactionPolicy
    ? deps.compactionPolicy.run({ used, limit, threshold, hard: hardEligible, soft: softEligible })
    : hardEligible
      ? 'hard'
      : softEligible
        ? 'soft'
        : 'skip'

  // ── Hard limit: web-agent-style synchronous fallback inside the run ──────
  // At 90% there is no time to wait for the next run: fold older history into a
  // summary (a completed background summary if one is ready, otherwise an
  // extractive one) and keep going. The array is mutated in place so the feed's
  // `history` reference stays valid.
  if (hardEligible && policy === 'hard') {
    const before = used
    const taken = deps.contextSummary?.take()
    let report: CompactReport | null = taken
      ? applyModelSummary(messages, taken.summary, {
          recentStart: taken.recentStart,
          contextLimitTokens: limit,
          hardLimit: true,
        })
      : null
    if (!report) {
      // No usable background summary: any pending task was built against the
      // pre-splice array, so drop it before folding history synchronously.
      deps.contextSummary?.invalidate()
      report = deps.compaction?.extract
        ? deps.compaction.extract(messages, limit, threshold, { hardLimit: true })
        : compressContextExtractively(messages, {
            thresholdTokens,
            contextLimitTokens: limit,
            hardLimit: true,
          })
    }
    if (report) {
      compactAcc.current = mergeCompactReports(compactAcc.current, report)
      hardLimit.passes += 1
      compressedThisTurn = true
      used = tokenCount(messages)
      const reduction = before > 0 ? (before - used) / before : 0
      if (reduction < 0.05) hardLimit.stalled = true
      yield {
        type: 'context_stats',
        usedTokens: used,
        limitTokens: limit,
        thresholdTokens,
        compressed: true,
        compressing: false,
        enabled,
        reason: 'hard-limit',
      }
    } else if (!hardLimit.warned) {
      hardLimit.warned = true
      hardLimit.stalled = true
      const warning: StreamBlock = {
        kind: 'meta',
        metaKind: 'compaction',
        text: '上下文已达 90% 硬上限，但没有可压缩的内容；本轮继续。',
      }
      blocks.push(warning)
      yield { type: 'block', block: warning }
    }
  }

  // ── Soft pass ────────────────────────────────────────────────────────────
  // In `summary` mode the background task owns this; running the legacy trim
  // here would delete tool bodies before the summarizer ever saw them. Stub /
  // no-key sessions keep the old per-turn trim so they still bound context.
  if (softEligible && !compressedThisTurn && (policy === 'soft' || policy === 'hard')) {
    const report = deps.compaction
      ? deps.compaction.compact(messages, limit, deps.compactThreshold)
      : compactToTarget(messages, limit, deps.compactThreshold)
    if (report) {
      compactAcc.current = mergeCompactReports(compactAcc.current, report)
      compressedThisTurn = true
      used = tokenCount(messages)
    }
  }

  // Report the context actually being sent this turn so the metrics chip tracks
  // real usage (the demo baseline is no longer the only source).
  yield { type: 'metrics', metrics: { ctxUsed: used } }
  yield {
    type: 'context_stats',
    usedTokens: used,
    limitTokens: limit,
    thresholdTokens,
    compressed: Boolean(deps.compressedAtStart || compressedThisTurn),
    compressing: false,
    enabled,
    reason: compressedThisTurn ? 'hard-limit' : 'run',
  }

  const calls: PendingToolCall[] = []
  let textAcc = ''
  // Frames of text the wire produced for this turn. ONE frame carrying a whole
  // paragraph means the upstream never streamed: it computed the answer, then
  // replayed it as a single delta. That is a gateway property, not a TUI one —
  // but silence here reads as a broken TUI, so it gets said out loud.
  let textFrames = 0
  let sawThinking = false
  const startedAt = Date.now()
  // Hold text/thinking blocks until the turn's tool_call set is known. On a
  // final turn (no tools) the file-edit meta must land BEFORE the three-part
  // note; mid-run the contract says body text should be empty anyway.
  const held: StreamBlock[] = []
  // Resolved once per turn rather than per item: a caller that supplies no chain
  // still gets one holding exactly `itemBlock`, so there is no second code path
  // for "no plugins".
  const itemToBlock = deps.itemToBlock ?? defaultItemChain()
  for await (const item of deps.llm.stream(messages, params.signal, params.tools(), {
    systemPrompt: deps.systemPrompt,
  })) {
    const b = itemToBlock.run(item)
    if (b) {
      if (b.kind === 'text') held.push(b)
      else {
        blocks.push(b)
        yield { type: 'block', block: b }
      }
    }
    if (item.type === 'tool_call') {
      calls.push({ tool: item.tool, args: item.args, callId: item.callId })
    } else if (item.type === 'text') {
      textFrames += 1
      textAcc += item.text
    } else if (item.type === 'thinking' && item.text.trim()) {
      // Reasoning counts as output: a model that only thought still answered
      // something, and calling that "nothing returned" would be wrong.
      sawThinking = true
    }
    // Long reasoning turns produce no tool boundary to hang a save on.
    checkpoint()
  }

  if (calls.length === 0 && !textAcc.trim() && !sawThinking) {
    // Nothing came back: no text, no tool call, no reasoning. Closing as done
    // without a word is how an endpoint answering 200 with an empty body looked
    // exactly like a model with nothing to say.
    yield {
      type: 'block',
      block: {
        kind: 'meta',
        err: true,
        text: '模型没有返回任何内容（无文本、无工具调用、无思考）——检查模型 id、端点地址与 wireFormat',
      },
    }
  }

  if (textFrames === 1 && textAcc.trim().length >= NON_STREAM_MIN_CHARS) {
    yield {
      type: 'block',
      block: {
        kind: 'meta',
        text: `上游未流式 · 整段 ${textAcc.trim().length} 字在 ${fmtMs(Date.now() - startedAt)} 后一次到达`,
      },
    }
  }

  // Final turn: one compacted-context notice (all rounds folded), then the
  // file-edit tally, then the model's summary — never a tip per LLM round.
  if (calls.length === 0 && compactAcc.current) {
    const report = compactAcc.current
    compactAcc.current = null
    const meta: StreamBlock = {
      kind: 'meta',
      metaKind: 'compaction',
      text: compactNote(report, deps.contextTokens, deps.compactThreshold),
    }
    blocks.push(meta)
    yield { type: 'block', block: meta }
  }
  const ledger = deps.fileEdits
  if (calls.length === 0 && ledger) {
    const editNote = ledger.formatMeta()
    if (editNote) {
      const meta: StreamBlock = { kind: 'meta', text: editNote }
      blocks.push(meta)
      yield { type: 'block', block: meta }
      ledger.clear()
    }
  }
  for (const b of held) {
    blocks.push(b)
    yield { type: 'block', block: b }
  }

  if (calls.length > 0 || textAcc.trim()) {
    const content = textAcc.trim()
    const assistant: LlmMessage = { role: 'assistant' }
    if (content) assistant.content = content
    if (calls.length > 0) {
      assistant.tool_calls = calls.map((c) => ({
        id: c.callId,
        type: 'function' as const,
        function: { name: c.tool, arguments: toolArgsString(c.args) },
      }))
    }
    messages.push(assistant)
  }
  return { calls, text: textAcc.trim() }
}

/** Resolve a HITL answer or reject quickly when the run signal aborts. */
function raceWithSignal<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(new Error('aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

/** Extract the JSON payload for approval detection (or pass through the raw result). */
function parseToolPayload(result: CallToolResult): unknown {
  const first = result.content[0]
  if (first && 'text' in first) {
    try {
      return JSON.parse(first.text)
    } catch {
      return first.text
    }
  }
  return null
}

/**
 * Run one agent turn loop.
 *
 * The public entry point, and the one place `eventOut` is applied. Wrapping the
 * whole loop — rather than routing every `yield` through a helper — is what
 * makes the outlet TOTAL: the close and error frames the inner loop emits from
 * its own `catch` pass the same chain exactly once, like every other frame.
 */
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
  const fileEdits = deps.fileEdits ?? new FileEditLedger()
  const runDeps: RunnerDeps = { ...deps, fileEdits }
  const compactAcc: { current: CompactReport | null } = { current: null }
  const hardLimit = { passes: 0, stalled: false, warned: false }
  deps.executor.setEditLedger(fileEdits)

  // Persist progress while the run is still streaming. Without this the session
  // file was written only once, in the `finally` below: a killed host lost the
  // whole turn, and a conversation whose first turn never finished had no file
  // at all (it vanished from the sidebar after a restart).
  const CHECKPOINT_MS = 3000
  let lastCheckpoint = 0
  const checkpoint = (force = false): void => {
    if (!params.onProgress) return
    const now = Date.now()
    if (!force && now - lastCheckpoint < CHECKPOINT_MS) return
    lastCheckpoint = now
    params.onProgress({
      messages: [...messages],
      blocks: coalesceBlocks(blocks),
      title: params.prompt.slice(0, 40),
    })
  }

  const flushCompactNote = function* (): Generator<AgentEvent, void> {
    const report = compactAcc.current
    if (!report) return
    compactAcc.current = null
    const meta: StreamBlock = {
      kind: 'meta',
      metaKind: 'compaction',
      text: compactNote(report, runDeps.contextTokens, runDeps.compactThreshold),
    }
    blocks.push(meta)
    yield { type: 'block', block: meta }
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
        text: params.prompt,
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
    let rounds = 0

    for (;;) {
      if (params.signal.aborted) throw new Error('aborted')
      rounds += 1
      // Drain queued interjections: batch consecutive user messages and inject
      // them (plus a priority reminder) into the conversation so the model
      // answers them within this run. Blocks are recorded for persistence but
      // NOT re-emitted — the frontend rendered them optimistically on submit.
      const drained = params.actionQueue?.dequeue() ?? []
      if (drained.length > 0) {
        messages.push({ role: 'user', content: buildQueuedPrompt(drained) })
        messages.push({ role: 'user', content: QUEUED_PRIORITY_REMINDER })
        blocks.push(...drained.map((q) => ({ kind: 'user' as const, text: q.text })))
        checkpoint(true)
      }

      // The turn-start seam. A stage may append a reminder, a wake message or a
      // plan step to the history before the model sees it. A returned array is
      // SPLICED into the run's array rather than replacing the reference: the
      // feed, the checkpoint and the caller all hold that same array.
      if (runDeps.turnStart) {
        const before = messages.length
        const start = runDeps.turnStart.run({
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
      )
      const calls = turn.calls
      llmMs += Date.now() - llmStart
      // The model turn (text/thinking) is complete: persist before tool work.
      checkpoint(true)

      // The continuation seam decides what happens after this round. It runs on
      // EVERY round (pursuit injects its nudge after a working round too), but a
      // "stop" only takes effect on a round with no tool calls: stopping with
      // `tool_calls` pending would leave the assistant message without matching
      // tool results, which the wire protocol rejects. The default terminal is
      // the pre-module rule — keep going when there is tool work or a queue.
      const queued = params.actionQueue?.hasMore() ?? false
      const continuation: ContinuationDecision = runDeps.continuation
        ? await runDeps.continuation.run({
            round: rounds,
            toolCalls: calls.length,
            queued,
            ...(params.sessionId ? { sessionId: params.sessionId } : {}),
          })
        : { continue: calls.length > 0 || queued }

      for (const tc of calls) {
        toolCount++
        const intent = toolIntent(tc.args)
        const note = toolNote(tc.tool, tc.args)
        if (!intent) {
          const toolBlock: StreamBlock = {
            kind: 'tool',
            name: tc.tool,
            status: 'err',
            callId: tc.callId,
            durationMs: 0,
            ...(note ? { note } : {}),
            output: MISSING_CALL_DESCRIPTION,
          }
          blocks.push(toolBlock)
          yield { type: 'block', block: toolBlock }
          messages.push({
            role: 'tool',
            tool_call_id: tc.callId,
            content: MISSING_CALL_DESCRIPTION,
          })
          checkpoint(true)
          continue
        }
        // Announce start so desktop/TUI can show every in-flight tool (a turn
        // may carry many calls; without this only the final done was mapped).
        const runBlock: StreamBlock = {
          kind: 'tool',
          name: tc.tool,
          status: 'run',
          callId: tc.callId,
          ...(note ? { note } : {}),
          intent,
        }
        blocks.push(runBlock)
        yield { type: 'block', block: runBlock }

        const ctx: ToolContext = {
          requestId: `run-${Date.now()}`,
          signal: params.signal,
          workspaceRoot: runDeps.workspaceRoot,
          ...(params.sessionId ? { sessionId: params.sessionId } : {}),
          ...(runDeps.surface ? { toolSurface: runDeps.surface } : {}),
          ...(runDeps.onSessionTitle ? { onSessionTitle: runDeps.onSessionTitle } : {}),
        }
        let result: CallToolResult
        // Tool timing spans the executor call(s) only — HITL waits for a human
        // answer are parked outside the measured window below.
        const toolStart = Date.now()
        let hitlMs = 0

        if (tc.tool === ASK_HUMAN_TOOL) {
          // `prompt` is the web/agent-service contract; `question` kept as a
          // fallback for old sessions and models trained on the previous schema.
          const askArgs = tc.args as Record<string, unknown>
          const q = String(askArgs.prompt ?? askArgs.question ?? '')
          // HITL OFF means no human is reachable — so do not block on one.
          // This path raises the prompt itself instead of going through the
          // executor, so it needs its own check; without it "禁用 hitl" silenced
          // approval prompts while ask_human kept waiting on somebody who had
          // deliberately switched the gate off. Said plainly in the result so
          // the model knows why it got nothing, rather than reading silence as
          // a refusal it might retry.
          if (deps.hitl?.required() === false) {
            result = {
              content: [
                { type: 'text', text: 'hitl module is off: no human is available to answer' },
              ],
            }
          } else {
            const id = `hitl-${tc.callId}`
            const answerPromise = params.onHtl(id, q)
            yield { type: 'hitl', id, callId: tc.callId, kind: 'ask_human', prompt: q }
            const hitlStart = Date.now()
            const answer = await raceWithSignal(answerPromise, params.signal)
            hitlMs += Date.now() - hitlStart
            yield { type: 'hitlDone', id }
            result = { content: [{ type: 'text', text: answer }] }
          }
        } else {
          const raw = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, ctx)
          const approval = detectToolApproval(tc.callId, parseToolPayload(raw))
          // The approval POLICY. `detect` is the old rule: only a call the tool
          // itself flagged is gated, and with the HITL module off the call is
          // re-issued without asking rather than left refused (see the original
          // note below — that distinction is still load-bearing).
          const policy: ToolApprovalDecision = runDeps.toolApproval
            ? runDeps.toolApproval.run({ tool: tc.tool, args: tc.args, callId: tc.callId })
            : 'detect'
          const skipPrompt =
            approval !== null &&
            (policy === 'allow' || (policy === 'detect' && runDeps.hitl?.required() === false))
          const needsPrompt =
            policy === 'ask' || (approval !== null && !skipPrompt && policy !== 'allow')
          if (policy === 'deny') {
            result = deniedApprovalResult(approval?.denyText ?? `已按策略拒绝执行工具 ${tc.tool}`)
          } else if (skipPrompt) {
            // With the HITL module OFF there is no gate — but the tool has
            // already come back saying "approval required", so simply skipping
            // the prompt would hand the model that refusal and let the command
            // silently not run. So the call is RE-ISSUED with the retry context.
            result = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
              ...ctx,
              ...(approval?.retryCtx ?? {}),
            })
          } else if (needsPrompt) {
            const id = approval?.hitl.id ?? `hitl-${tc.callId}`
            const prompt = approval?.hitl.prompt ?? `允许执行工具 ${tc.tool}？`
            const answerPromise = params.onHtl(id, prompt)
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
              result = await runDeps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
                ...ctx,
                ...(approval?.retryCtx ?? {}),
              })
            } else {
              result = deniedApprovalResult(approval?.denyText ?? `已拒绝执行工具 ${tc.tool}`)
            }
          } else {
            result = raw
          }
        }
        toolMs += Math.max(0, Date.now() - toolStart - hitlMs)

        const out = result.content
          .map((c) => ('text' in c ? c.text : JSON.stringify(c.json)))
          .join('\n')
        const isErr = result.isError === true
        const toolBlock: StreamBlock = {
          kind: 'tool',
          name: tc.tool,
          status: isErr ? 'err' : 'done',
          callId: tc.callId,
          durationMs: Math.max(0, Date.now() - toolStart - hitlMs),
          ...(note ? { note } : {}),
          intent,
          output: out,
        }
        blocks.push(toolBlock)
        yield { type: 'block', block: toolBlock }
        messages.push({ role: 'tool', tool_call_id: tc.callId, content: out })
        checkpoint(true)
        // The tool process has already been killed. Stop this run before the
        // next tool or the next model turn.
        if (params.signal.aborted) throw new Error('aborted')
      }

      // Injection happens AFTER tool results are in the history: a user message
      // between an assistant `tool_calls` message and its results would break
      // the wire protocol. This is also where pursuit asks for another round.
      if (continuation.inject) {
        messages.push({ role: 'user', content: continuation.inject })
        checkpoint(true)
      }
      // Stop only when the model produced nothing to execute, nothing was queued
      // mid-turn, and no stage asked for another turn.
      if (calls.length === 0 && !continuation.continue && !continuation.inject) break

      // One model turn is over, tools and all. Observational by contract: the
      // seam cannot change the transcript (that is `turnStart`'s and
      // `continuation`'s job), so memory/plan/title/observability stages can
      // hook here without a way to corrupt the run.
      runDeps.turnEnd?.run({
        round: rounds,
        messages,
        text: turn.text,
        toolCalls: calls.length,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      })

      if (maxRounds !== undefined && rounds >= maxRounds) {
        yield {
          type: 'block',
          block: {
            kind: 'meta',
            text: `已达到本次运行的最大模型轮数（${maxRounds}），提前结束`,
          },
        }
        break
      }
    }

    // Safety net: a run that never reached a final (no-tool) turn still owes
    // the folded compact notice (e.g. abort right after tools).
    yield* flushCompactNote()
    yield {
      type: 'block',
      block: { kind: 'close', stats: closeStats(llmMs, toolMs, toolCount) },
    }
    yield { type: 'state', state: 'done' }
  } catch (err) {
    // Never swallow the reason: "run failed" alone hides protocol/endpoint
    // problems (e.g. a gateway answering in the wrong wire protocol looks like an
    // empty answer). The old 200-char cap cut provider error bodies mid-JSON, so
    // the user could not see the status code and the endpoint's explanation.
    // Keep a generous ceiling only as a guard against a pathological multi-MB
    // response, and mark it when it actually applies.
    const reason = err instanceof Error ? err.message : String(err)
    const ERROR_TEXT_LIMIT = 8_000
    const detail =
      reason.length > ERROR_TEXT_LIMIT
        ? `${reason.slice(0, ERROR_TEXT_LIMIT)}\n…（错误信息过长，已截断；完整内容见日志）`
        : reason
    yield {
      type: 'block',
      block: {
        kind: 'text',
        text: params.signal.aborted ? 'run interrupted' : `run failed · ${detail}`,
      },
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
