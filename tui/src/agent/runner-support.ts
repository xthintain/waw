import type { AgentEvent } from '../feed/events.js'

import type { RunParams, CallToolResult, StreamBlock, ToolSurfaceView } from './types.js'

import {
  classifyLlmFinish,
  isRetryableLlmError,
  resolveLlmRetry,
  type LlmMessage,
  type LlmUserContent,
  type LlmUserContentPart,
  type LlmRetryPolicy,
  type LlmStreamItem,
} from '@waw/llm-compat'

import type { LlmProvider } from './llm.js'

import {
  compactNote,
  compactToTarget,
  mergeCompactReports,
  MEASURED_PROMPT_MIN_RATIO,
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

import type { QueuedUserInput } from './action-queue.js'

import { fmtMs } from '../lib/format.js'

import { createChain, type Chain } from '../core/chain.js'

import type { CompactionConnector, HitlConnector } from '../core/connectors.js'

import { FileEditLedger } from './file-edit-ledger.js'
import type { WorkspaceChangePort } from './workspace-changes/index.js'

import type {
  CompactionInput,
  ContinuationDecision,
  ContinuationInput,
  ToolApprovalDecision,
  ToolApprovalInput,
  RunEndInput,
  TurnEndInput,
  TurnStartInput,
} from './pipelines.js'

/**
 * Text length at which a single-frame stream is worth calling out: below this
 * a one-shot reply ("在的") is normal and saying anything would be noise.
 */
export const NON_STREAM_MIN_CHARS = 40

/**
 * One queued entry as the model should read it: its text, plus the images it
 * carried.
 *
 * `content` is what the attachment mechanism built for that interjection
 * (images inlined as `image_url`, other files folded into the text as path
 * lines). Falling back to `text` keeps the plain case byte-identical.
 */
function queuedEntry(entry: QueuedUserInput): { text: string; images: LlmUserContentPart[] } {
  const content = entry.content
  if (content === undefined) return { text: entry.text, images: [] }
  if (typeof content === 'string') return { text: content, images: [] }
  const texts: string[] = []
  const images: LlmUserContentPart[] = []
  for (const part of content) {
    if (part.type === 'text') texts.push(part.text)
    else if (part.type === 'image_url') images.push(part)
  }
  return { text: texts.join('\n').trim() || entry.text, images }
}

/**
 * Merge a batch of queued user messages into one prompt, numbered in order.
 *
 * Returns a plain string when nothing carried an image, so the common case
 * stays one text message. With images it returns content parts: the same
 * numbered text first, then every queued image. Dropping them here is what made
 * a queued screenshot reach the model as bare text while the bubble showed its
 * thumbnail.
 */
export function buildQueuedPrompt(users: QueuedUserInput[]): LlmUserContent {
  const entries = users.map((entry) => queuedEntry(entry))
  const lines = entries.map((entry, i) => `[排队请求 ${i + 1}] ${entry.text}`)
  const body = `用户在对话进行中追加了以下排队请求，请一并处理（数量：${users.length}）：\n${lines.join('\n')}`
  const images = entries.flatMap((entry) => entry.images)
  if (images.length === 0) return body
  return [{ type: 'text', text: body }, ...images]
}

/** Priority contract: the model should honor P1/P2/P3 (or judge itself). */
export const QUEUED_PRIORITY_REMINDER = `（系统提示）以下是用户在运行期间追加的排队请求。请：
1. 识别每条请求的优先级：用户若明确标注 P1/P2/P3，按标注执行（数字越小优先级越高）；未标注时由你自主判断。
2. 这些请求不分先后顺序，请按优先级从高到低一并处理，不要遗漏任何一条。
3. 处理时以当前对话上下文为准，把它们作为追加到当前任务中的新指令看待。`

/** Close-of-run stats carried on the `close` block for the frontend ledger. */
export function closeStats(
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
  /**
   * Tokens the request carries besides `messages`: the system prompt and the
   * advertised tool schemas. The window holds them too, so `used` must include
   * them — counting history alone fired compaction tens of thousands of tokens
   * late and made the meter report a fraction of the real occupancy.
   */
  overheadTokens?: number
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
   * `extractive` — the legacy per-turn tool-body trim, used when there is no
   * provider to summarize with (no key) or when the capability has no summary
   * implementation.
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
   * The workspace snapshot for this run, when the host can take one.
   *
   * It measures files the per-call pass cannot see — a shell command, a script,
   * a formatter — and its rows replace those guesses at summary time. Absent
   * (tests, an embedding host) leaves the per-call behaviour untouched.
   */
  workspaceChanges?: WorkspaceChangePort
  /**
   * The lifecycle seams, all optional so a caller that predates them keeps the
   * old behaviour. Each is an identity chain when the composition supplies it
   * with nothing inserted; omitting one means "no policy of this kind", which the
   * loop resolves to exactly the behaviour it had.
   */
  turnStart?: Chain<TurnStartInput, TurnStartInput | Promise<TurnStartInput>>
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
  /** Observational run-end hook: outcome, totals and the terminal reason. */
  runEnd?: Chain<RunEndInput, void>
  /**
   * Whether the loop continues after a turn, and what it injects to do so.
   * A stage may return a Promise (pursuit reads the session's goal/plan from
   * disk); the loop awaits it. The default terminal stays synchronous.
   */
  continuation?: Chain<ContinuationInput, ContinuationDecision | Promise<ContinuationDecision>>
  /** The event outlet: a stage may rewrite or drop a frame on its way out. */
  eventOut?: Chain<AgentEvent, AgentEvent | null>
  /**
   * Re-issue a model request the provider dropped (transport cut, 5xx, an
   * upstream timeout reported as `api_error`). Default: five retries, waiting
   * 3s then doubling up to 30s. See `llm-retry.ts` for why this sits here
   * rather than in the wire parser.
   */
  llmRetry?: LlmRetryPolicy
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
export function toolArgsString(args: unknown): string {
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
export async function* llmTurn(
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
  /**
   * This run's uncommitted text, read by the checkpoint so a kill mid-answer
   * keeps what the model has written (see `TurnSnapshot.pendingText`).
   */
  pending: { text: string },
): AsyncGenerator<
  AgentEvent,
  {
    calls: PendingToolCall[]
    text: string
    thinking: string
    thinkingMs?: number
    /** How the wire ended, for the run ledger. Absent when it was aborted. */
    finish?: {
      stopReason?: string
      end: 'message_stop' | 'done' | 'completed' | 'eof'
      /** The tool whose arguments were cut, when a call had to be dropped. */
      incompleteTool?: string
    }
    usage?: { promptTokens?: number; completionTokens?: number }
    /**
     * The turn's text blocks, held back so the caller can place them after the
     * run's file-edit tally (which belongs before the final answer).
     */
    held: StreamBlock[]
  }
> {
  const limit = deps.contextTokens
  const threshold = deps.compactThreshold ?? 0.85
  const thresholdTokens = Math.max(0, Math.floor(limit * threshold))
  const hardAt = Math.floor(limit * (deps.hardLimitThreshold ?? HARD_LIMIT_RATIO))
  // Two switches, both must be on: the user's config (`autoCompact`) and the
  // module registry (the panel can turn compaction off mid-session). Reading the
  // connector alone made `autoCompact:false` a no-op whenever the module existed.
  const enabled = deps.autoCompact !== false && (deps.compaction ? deps.compaction.enabled() : true)
  const overhead = Math.max(0, deps.overheadTokens ?? 0)
  let used = tokenCount(messages) + overhead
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
    // The pass itself is synchronous, but the composer's strip still opens on
    // this frame: the run is held here until the fold is done, and the UI should
    // say why instead of looking stuck between two rounds.
    yield {
      type: 'context_stats',
      usedTokens: used,
      limitTokens: limit,
      thresholdTokens,
      compressed: false,
      compressing: true,
      blocking: true,
      enabled,
      reason: 'hard-limit',
    }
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
      used = tokenCount(messages) + overhead
      const reduction = before > 0 ? (before - used) / before : 0
      if (reduction < 0.05) hardLimit.stalled = true
      yield {
        type: 'context_stats',
        usedTokens: used,
        limitTokens: limit,
        thresholdTokens,
        compressed: true,
        compressing: false,
        blocking: false,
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
  // here would delete tool bodies before the summarizer ever saw them. Keyless
  // sessions keep the old per-turn trim — no model, so no summary to wait for.
  if (softEligible && !compressedThisTurn && (policy === 'soft' || policy === 'hard')) {
    const report = deps.compaction
      ? deps.compaction.compact(messages, limit, deps.compactThreshold)
      : compactToTarget(messages, limit, deps.compactThreshold)
    if (report) {
      compactAcc.current = mergeCompactReports(compactAcc.current, report)
      compressedThisTurn = true
      used = tokenCount(messages) + overhead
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
    blocking: false,
    enabled,
    reason: compressedThisTurn ? 'hard-limit' : 'run',
  }

  const calls: PendingToolCall[] = []
  // Provider-reported accounting for THIS LLM call. Endpoints that never send a
  // usage frame leave it null and the estimate stays the only source.
  let measuredUsage: { promptTokens?: number; completionTokens?: number } | null = null
  // How the wire terminated. A `finish` item is accounting, not content: it is
  // captured for the ledger and never shown as a block.
  let finishInfo: {
    stopReason?: string
    end: 'message_stop' | 'done' | 'completed' | 'eof'
    incompleteTool?: string
  } | null = null
  let textAcc = ''
  // The turn's displayed reasoning, handed to the caller so each tool block
  // can carry the "why" of its call (see `StreamBlock.kind: 'tool'.thinking`).
  let thinkAcc = ''
  let thinkStart: number | null = null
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
  const retry = resolveLlmRetry(deps.llmRetry)
  for (let attempt = 0; ; attempt += 1) {
    try {
      for await (const item of deps.llm.stream(messages, params.signal, params.tools(), {
        systemPrompt: deps.systemPrompt,
      })) {
        // Accounting is not content: never a block, never chained, never shown.
        if (item.type === 'usage') {
          measuredUsage = {
            ...(typeof item.promptTokens === 'number' ? { promptTokens: item.promptTokens } : {}),
            ...(typeof item.completionTokens === 'number'
              ? { completionTokens: item.completionTokens }
              : {}),
          }
          continue
        }
        if (item.type === 'finish') {
          finishInfo = {
            end: item.end,
            ...(item.stopReason ? { stopReason: item.stopReason } : {}),
            ...(item.incompleteTool ? { incompleteTool: item.incompleteTool } : {}),
          }
          continue
        }
        const b = itemToBlock.run(item)
        if (b) {
          if (b.kind === 'text') held.push(b)
          else {
            if (b.kind === 'thinking') {
              thinkAcc += b.text
              thinkStart ??= Date.now()
            }
            blocks.push(b)
            yield { type: 'block', block: b }
          }
        }
        if (item.type === 'tool_call') {
          calls.push({ tool: item.tool, args: item.args, callId: item.callId })
        } else if (item.type === 'text') {
          textFrames += 1
          textAcc += item.text
          // The body is held, not committed: the checkpoint can only keep it as
          // the run's draft. Updated here (not after the loop) so the text being
          // written is what a kill leaves behind.
          pending.text = textAcc
        } else if (item.type === 'thinking' && item.text.trim()) {
          // Reasoning counts as output: a model that only thought still answered
          // something, and calling that "nothing returned" would be wrong.
          sawThinking = true
        }
        // Long reasoning turns produce no tool boundary to hang a save on.
        checkpoint()
      }
      break
    } catch (err) {
      const retryNo = attempt + 1
      if (params.signal.aborted || retryNo > retry.attempts || !isRetryableLlmError(err)) {
        throw err
      }
      // This attempt did not commit: text blocks are still held, and no tool
      // call has run yet. Discard them so the re-issued request cannot show the
      // same paragraph twice or execute a call the model never finished.
      held.length = 0
      calls.length = 0
      textAcc = ''
      pending.text = ''
      textFrames = 0
      thinkAcc = ''
      thinkStart = null
      sawThinking = false
      finishInfo = null
      measuredUsage = null
      const delay = retry.delayMs(retryNo)
      const reasonText = (err instanceof Error ? err.message : String(err)).slice(0, 300)
      const notice: StreamBlock = {
        kind: 'meta',
        text: `模型请求中断（${reasonText}），${Math.round(delay / 1000)}s 后进行第 ${retryNo}/${retry.attempts} 次重试`,
      }
      blocks.push(notice)
      yield { type: 'block', block: notice }
      await retry.wait(delay, params.signal)
      if (params.signal.aborted) throw err
    }
  }

  // The endpoint's own count for the request just made. `promptTokens` covers
  // the whole request — system prompt, tool schemas and history — so the meter
  // stops guessing about what MCP/plugins/skills put on the wire; the estimate
  // rides along so the feed can calibrate later turns to the same tokenizer.
  //
  // Only when it is a PROMPT count. Some gateways (magpie's `group/*` with
  // server-side prompt caching) report just the uncached delta and zero the
  // cache fields — a 224k-token request answers `input_tokens: 2409`. Publishing
  // that as the window's fill level made the chip flip between 227k and 2.4k
  // every round, and taught the feed a bogus calibration on the way. Below
  // `MEASURED_PROMPT_MIN_RATIO` of our own estimate the count is describing
  // something else; keep the estimate and say nothing measured.
  const measuredPrompt = measuredUsage?.promptTokens
  const measuredIsPromptSize =
    measuredPrompt != null && measuredPrompt >= used * MEASURED_PROMPT_MIN_RATIO
  if (measuredPrompt != null && measuredIsPromptSize) {
    yield { type: 'metrics', metrics: { ctxUsed: measuredPrompt } }
    yield {
      type: 'context_stats',
      usedTokens: measuredPrompt,
      limitTokens: limit,
      thresholdTokens,
      compressed: Boolean(deps.compressedAtStart || compressedThisTurn),
      compressing: false,
      enabled,
      reason: 'run',
      measured: true,
      estimatedTokens: Math.max(1, used),
    }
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

  // One compacted-context notice (all rounds folded) — never a tip per LLM
  // round. The file-edit tally is the runner's: only a round that actually
  // ends the run may measure and clear it.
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

  // A tool call still being written when the stream ended spoils the round: a
  // batch that refers to a call the model never finished is not safe to run.
  // Drop them all (before the assistant message is recorded, or the next
  // request would carry tool_calls with no matching results) and let the runner
  // ask the model to re-issue them.
  const turnFinishClass = classifyLlmFinish(finishInfo ?? undefined, {
    sawToolCalls: calls.length > 0,
  })
  if (turnFinishClass === 'incomplete') {
    calls.length = 0
    // NO transcript notice. Asking the model to re-issue a cut-off call is the
    // system working as designed, not something the user has to act on — and a
    // retry loop printed one per attempt, so a slow upstream filled the screen
    // with identical "discarded, resending" lines. The model is still told what
    // happened (runner.ts, INCOMPLETE_TOOL_CALL_NUDGE); the user is not.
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
  // The text is committed now (block in `blocks`, message in `messages`): a
  // draft of it would be saved beside the real thing and replayed twice.
  pending.text = ''
  return {
    calls,
    text: textAcc.trim(),
    thinking: thinkAcc.trim(),
    ...(thinkStart !== null ? { thinkingMs: Math.max(0, Date.now() - thinkStart) } : {}),
    ...(finishInfo ? { finish: finishInfo } : {}),
    ...(measuredUsage ? { usage: measuredUsage } : {}),
    held,
  }
}

/** Resolve a HITL answer or reject quickly when the run signal aborts. */
export function raceWithSignal<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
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
export function parseToolPayload(result: CallToolResult): unknown {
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
