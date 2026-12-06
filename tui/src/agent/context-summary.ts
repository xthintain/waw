// agent/context-summary.ts — model summarization + extractive fallback.
//
// Ported from `services/agent-service/src/business/context/` (web agent), minus
// the LLM-hub indirection: the TUI host has one active provider, so a summary
// uses the same `LlmProvider` the next turn will use.
//
// Two entry points share one rule set:
//   · modelCompressContext()   – background LLM summary (soft threshold)
//   · compressContextExtractively() – synchronous fallback (hard limit / failure)
//
// Both rebuild the message array IN PLACE so `feed.history` — the same array a
// run holds — stays valid.
import type { LlmMessage } from '@waw/llm-compat'
import { llmUserText } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'
import { estimateMessageTokens, estimateTokens, type CompactReport } from './context.js'

/** Output cap for a model-written summary. */
export const MAX_COMPRESS_TOKENS = 10_000

/** Fraction of the window that forces a synchronous pass inside a run. */
export const HARD_LIMIT_RATIO = 0.9

/**
 * Target share of non-system-prompt conversation history kept after compaction.
 *
 * 0.10 means at least 90% of conversation history tokens (excluding fixed
 * system prompt + tool schema overhead) are reclaimed; full verbatim older
 * messages are archived so the model can read them back on demand via
 * `session::read_compacted`.
 */
export const HISTORY_KEEP_RATIO = 0.1

/** Share of pre-compaction history reserved for the verbatim recent tail (capped). */
export const HISTORY_RECENT_SHARE = 0.045
const MAX_RECENT_HISTORY_TOKENS = 6_000

/** Share of older history aimed for by the model summary (capped at MAX_COMPRESS_TOKENS). */
export const HISTORY_SUMMARY_SHARE = 0.04

/** Marker on a user message that represents folded older history. */
export const SUMMARY_MARKER = '[上下文压缩]'
const EXTRACTIVE_MARKER = '[系统 — 上下文自动压缩]'

/** Target post-compaction non-system-prompt history tokens (≤10% of before → ≥90% reduction). */
export function computeHistoryTargetTokens(historyBeforeTokens: number): number {
  if (historyBeforeTokens <= 0) return 0
  return Math.max(120, Math.floor(historyBeforeTokens * HISTORY_KEEP_RATIO))
}

/** Verbatim recent-tail budget sized for ≥90% history reduction. */
export function computeRecentBudgetTokens(historyBeforeTokens: number): number {
  if (historyBeforeTokens <= 0) return 1
  return Math.max(
    1,
    Math.min(Math.floor(historyBeforeTokens * HISTORY_RECENT_SHARE), MAX_RECENT_HISTORY_TOKENS),
  )
}

/** Target summary token budget sized so summary + recent stays ≤10% of history. */
export function computeSummaryTargetTokens(historyBeforeTokens: number): number {
  if (historyBeforeTokens <= 0) return 300
  return Math.max(
    300,
    Math.min(MAX_COMPRESS_TOKENS, Math.floor(historyBeforeTokens * HISTORY_SUMMARY_SHARE)),
  )
}

/** Append an archive read-back notice to the `[上下文压缩]` message in place. */
export function stampArchiveNotice(messages: LlmMessage[], notice: string): void {
  const first = messages[0]
  if (!first || !isSummaryMessage(first) || typeof first.content !== 'string') return
  if (first.content.includes(notice)) return
  messages[0] = { ...first, content: `${first.content.trimEnd()}\n\n${notice}` }
}

/**
 * How much of the window an extractive summary may spend.
 *
 * The old fallback kept "the last 40 lines" — a fixed line count, so in a long
 * session the oldest content (often the request and its constraints) was
 * dropped every single pass, and the amount kept had no relation to the window.
 */
export const EXTRACTIVE_BUDGET_RATIO = 0.1

/**
 * Per-item clips for folded text.
 *
 * Both ends are kept: an intent or a command often starts the message, an error
 * or a question lands at its end. A single head-slice (the old 160/120/80-char
 * rule) systematically deleted the second half — which is where tool failures
 * and "so what should we do" live.
 */
const CLIP = {
  userHead: 600,
  userTail: 400,
  assistantHead: 400,
  assistantTail: 200,
  argsHead: 400,
  argsTail: 200,
  resultHead: 300,
  resultTail: 500,
} as const

/** One completed background summary. */
export interface ContextSummary {
  summary: string
  /** Index in the history the task was started against. */
  recentStart: number
  /** `historyVersion` at task start; a mismatch makes the result stale. */
  version: number
}

/** What the runner/feed can take from the background summary task. */
export interface ContextSummaryPort {
  /** Consume the completed summary, or null when none is ready/valid. */
  take(): ContextSummary | null
  /** Drop an in-flight summary; the history it was built against changed. */
  invalidate(): void
}

/**
 * Priority weights injected into the summarizer prompt (ported verbatim from
 * the web agent, where they were tuned against long tool-heavy sessions).
 */
export const COMPRESSION_PRIORITY_GUIDE = `请按以下优先级决定保留/舍弃与压缩权重：
1. 出现先后：越靠后的内容越重要，优先保留与完整表达。
2. 出现次数：同一信息/主题出现次数越多越重要，可合并重复并强化。
3. 用户确定性表达：用户使用「必须/一定/绝对/确定/需要」等肯定表达的内容优先级最高；「可能/或许/如果/大概」等不确定表达可适度压缩。
其余由你自主判断：保留用户当前意图、目标、未解决问题、关键结论、待办；工具输出的冗长内容可概括为要点。`

/** Both ends of a long text, with the elided middle named. */
function clipAround(text: string, head: number, tail: number): string {
  if (text.length <= head + tail + 24) return text
  return `${text.slice(0, head)} …[省略 ${text.length - head - tail} 字符]… ${text.slice(-tail)}`
}

function shortId(id: string): string {
  return id.slice(0, 8)
}

/**
 * Assemble the summarizer prompt.
 *
 * What this prompt does NOT contain is gone forever: the summarizer cannot keep
 * what it never saw. Measured before this rewrite, an 18k-token fold produced a
 * 1197-token prompt holding every user/assistant sentence but not one tool fact
 * — no command arguments, no file paths, no error text past the first 200
 * characters — so a later "what did we change?" had no answer anywhere.
 */
export function buildCompressionPrompt(older: LlmMessage[]): string {
  const lines: string[] = []
  for (const m of older) {
    if (m.role === 'user') {
      // The marker is a separate line; strip it BEFORE collapsing whitespace or
      // there is no line left to find and the body comes out empty.
      const summaryMessage = isSummaryMessage(m)
      const raw = summaryMessage
        ? stripSummaryMarker(llmUserText(m.content))
        : llmUserText(m.content)
      const text = raw.replace(/\s+/g, ' ').trim()
      if (text) {
        // A previous compaction's output is the only copy of everything older
        // than it; label it so the summarizer carries it forward instead of
        // treating it as one more user utterance to compress away.
        lines.push(summaryMessage ? `【上一轮压缩摘要 — 内容原样保留】${text}` : `用户: ${text}`)
      }
    } else if (m.role === 'assistant') {
      const text = (m.content ?? '').replace(/\s+/g, ' ').trim()
      if (text) lines.push(`助手: ${text}`)
      for (const call of m.tool_calls ?? []) {
        // The arguments ARE the work: which file, which command, which branch.
        // Names alone ("工具调用: shell::exec") cannot be summarized usefully.
        const args = String(call.function.arguments ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        lines.push(
          `工具调用(${shortId(call.id)}): ${call.function.name} ` +
            clipAround(args, CLIP.argsHead, CLIP.argsTail),
        )
      }
    } else if (m.role === 'tool') {
      const text = m.content.replace(/\s+/g, ' ').trim()
      lines.push(
        `工具结果(${shortId(m.tool_call_id)}): ` +
          clipAround(text, CLIP.resultHead, CLIP.resultTail),
      )
    }
  }
  const body = lines.join('\n')
  const inputTokens = estimateMessageTokens(older)
  const targetTokens = computeSummaryTargetTokens(inputTokens)
  return `你是上下文压缩器。下面是较早的一段对话历史（已超过压缩阈值）。请将其压缩为一份高密度、保留关键事实的紧凑摘要，作为后续对话的「压缩上下文」。
${COMPRESSION_PRIORITY_GUIDE}
必须原样保留（能写多具体就写多具体，不要改写、不要省略）：
- 用户的目标、约束与明确要求，尤其"必须/不要/一定/只能"这类原话；
- 已经做过的事：改过哪些文件（完整路径）、跑过哪些命令（含关键参数）、在哪个分支上；
- 关键结果与报错原文（报错信息、失败的测试名、关键输出），不要只写"执行失败"；
- 已确定的结论与决策、未解决的问题、待办事项、当前进度。
可以大幅压缩或概括：重复的日志、冗长的工具输出、已经完成的中间探索步骤（被折叠的完整原文会自动归档，后续不确定细节时可通过 \`session::read_compacted\` 回查，无需在摘要里复述大段原文）。

输出要求：
- 用中文，分段清晰，按主题而非按时间流水账。
- 目标将非系统提示词对话历史至少压缩 90%，摘要篇幅控制在待压缩内容的 3%–4%（约 ${targetTokens} tokens），上限 ${MAX_COMPRESS_TOKENS} tokens。
- 宁可写关键路径/报错/决策，也不要把字数浪费在寒暄与重复过程描述上。
- 只输出压缩后的摘要正文，不要额外解释。

待压缩对话：
${body}`.trim()
}

/**
 * Ask the active provider for a summary. Throws on transport errors; the caller
 * decides whether to fall back. An empty answer is reported as `compressed:false`
 * rather than a successful empty summary.
 */
export async function modelCompressContext(
  provider: LlmProvider,
  older: LlmMessage[],
  opts: { signal?: AbortSignal; systemPrompt?: string } = {},
): Promise<{ summary: string; compressed: boolean; chars: number }> {
  const systemPrompt =
    opts.systemPrompt ??
    `你是一个上下文压缩器。请把用户给出的对话历史压缩为保留关键信息的紧凑摘要（中文），按优先级权重取舍，全文不超过 ${MAX_COMPRESS_TOKENS} tokens。只输出摘要正文。`
  const prompt = buildCompressionPrompt(older)
  const signal = opts.signal ?? new AbortController().signal
  let text = ''
  for await (const item of provider.stream([{ role: 'user', content: prompt }], signal, undefined, {
    systemPrompt,
    reasoningEffort: 'off',
  })) {
    if (item.type === 'text') text += item.text
  }
  const trimmed = text.trim()
  if (!trimmed) return { summary: '', compressed: false, chars: 0 }
  // Clip by TOKENS, not characters: "10k tokens" used to mean 40k characters,
  // and a Chinese summary is about one token per character — so the cap let a
  // CJK summary run to four times the intended size.
  const summary = clipToTokens(trimmed, MAX_COMPRESS_TOKENS)
  return {
    summary,
    compressed: true,
    chars: estimateMessageTokens([{ role: 'user', content: summary }]),
  }
}

/**
 * Clip a summary to a token budget, keeping both ends (the head states the
 * situation, the tail carries the current state and the open tasks).
 */
function clipToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return text
  const tokens = estimateTokens(text)
  if (tokens <= maxTokens) return text
  let keep = Math.max(40, Math.floor(text.length * (maxTokens / tokens)))
  let out = clipAt(text, keep)
  while (estimateTokens(out) > maxTokens && keep > 20) {
    keep = Math.floor(keep * 0.9)
    out = clipAt(text, keep)
  }
  return out
}

function clipAt(text: string, keep: number): string {
  const head = Math.max(1, Math.floor(keep * 0.6))
  const tail = Math.max(1, keep - head)
  return `${text.slice(0, head)}\n…[摘要截断]…\n${text.slice(-tail)}`
}

/** True for a message this module (or the web agent) wrote as a summary. */
export function isSummaryMessage(m: LlmMessage): boolean {
  if (m.role !== 'user' || typeof m.content !== 'string') return false
  return m.content.startsWith(SUMMARY_MARKER) || m.content.startsWith(EXTRACTIVE_MARKER)
}

/** A summary's body without the marker line it is wrapped in. */
function stripSummaryMarker(text: string): string {
  if (!text.startsWith(SUMMARY_MARKER) && !text.startsWith(EXTRACTIVE_MARKER)) return text
  const at = text.indexOf('\n')
  return at < 0 ? '' : text.slice(at + 1)
}

/** How many tokens an extractive summary may spend for a given window. */
export function extractiveBudget(contextLimitTokens: number): number {
  if (contextLimitTokens <= 0) return 4_000
  return Math.min(
    MAX_COMPRESS_TOKENS,
    Math.max(600, Math.round(contextLimitTokens * EXTRACTIVE_BUDGET_RATIO)),
  )
}

function extractiveLine(m: LlmMessage): string | null {
  if (m.role === 'user') {
    const text = llmUserText(m.content).replace(/\s+/g, ' ').trim()
    if (!text) return null
    return `用户: ${clipAround(text, CLIP.userHead, CLIP.userTail)}`
  }
  if (m.role === 'assistant') {
    const text = (m.content ?? '').replace(/\s+/g, ' ').trim()
    const parts: string[] = []
    if (text) parts.push(`助手: ${clipAround(text, CLIP.assistantHead, CLIP.assistantTail)}`)
    for (const call of m.tool_calls ?? []) {
      const args = String(call.function.arguments ?? '')
        .replace(/\s+/g, ' ')
        .trim()
      parts.push(
        `工具调用(${shortId(call.id)}): ${call.function.name} ` +
          clipAround(args, CLIP.argsHead, CLIP.argsTail),
      )
    }
    return parts.length > 0 ? parts.join('\n') : null
  }
  if (m.role === 'tool') {
    const text = (typeof m.content === 'string' ? m.content : '').replace(/\s+/g, ' ').trim()
    return (
      `工具结果(${shortId(m.tool_call_id)}): ` + clipAround(text, CLIP.resultHead, CLIP.resultTail)
    )
  }
  return null
}

/**
 * The text a compacted body is replaced with when no model summary exists.
 *
 * Two rules keep it from destroying history a little more on every pass:
 *   · a previous summary is carried through VERBATIM — clipping it (one
 *     160-char line before this) made each subsequent fold lose most of what
 *     the one before had kept: measured 479 → 154 tokens on the second pass;
 *   · the cut-off is a TOKEN budget, not "the last 40 lines", so a long
 *     session keeps its oldest constraints instead of always dropping them.
 */
export function summarizeOlderMessages(
  older: LlmMessage[],
  opts: { budgetTokens?: number } = {},
): string {
  const budget = Math.max(200, Math.floor(opts.budgetTokens ?? 4_000))
  const kept: string[] = []
  for (const m of older) {
    if (m.role !== 'user' || !isSummaryMessage(m)) continue
    // Drop this module's own marker line: the next fold re-wraps the body, and
    // carrying it made the marker nest one level deeper on every pass.
    const text = stripSummaryMarker(llmUserText(m.content)).trim()
    if (text) kept.push(text)
  }
  let used = estimateTokens(kept.join('\n'))
  const lines: string[] = []
  // Newest first: when the budget runs out, the least recent lines go.
  for (let i = older.length - 1; i >= 0; i -= 1) {
    const m = older[i]
    if (!m || isSummaryMessage(m)) continue
    const line = extractiveLine(m)
    if (!line) continue
    const cost = estimateTokens(line)
    if (used + cost > budget && lines.length > 0) break
    used += cost
    lines.unshift(line)
  }
  return [...kept, ...lines].join('\n').trim() || '（无可用摘要）'
}

/**
 * Pick the first index of the suffix that must stay verbatim.
 *
 * Never starts on a `tool` message: tool results are paired with the assistant
 * `tool_calls` above them, and starting in the middle of that pair produces a
 * wire request the provider rejects. Prefers a user boundary at or before the
 * candidate, and never drops the final user message.
 */
export function safeRecentStart(messages: LlmMessage[], candidate: number): number {
  if (messages.length === 0) return 0
  const last = messages.length - 1
  const at = Math.max(0, Math.min(candidate, last))

  // Prefer the nearest user boundary at or AFTER the candidate: starting there
  // keeps the suffix legal even when the candidate lands inside a tool run.
  for (let i = at; i <= last; i += 1) {
    if (messages[i]?.role === 'user') return i
  }
  // If a user boundary is close behind the candidate, snap to it; do NOT walk
  // hundreds of messages back to the start of a huge single-turn tool loop, or
  // the pass folds almost nothing and leaves the run permanently above threshold.
  for (let i = at - 1; i >= 1; i -= 1) {
    if (messages[i]?.role === 'user') {
      if (at - i <= 6) return i
      break
    }
  }
  // Inside a long single-turn tool run: start on the nearest non-tool message
  // (assistant turn boundary) so `[上下文压缩]` (user) → assistant → tool stays valid.
  for (let i = at; i <= last; i += 1) {
    if (messages[i]?.role !== 'tool') return i
  }
  for (let i = at - 1; i >= 1; i -= 1) {
    if (messages[i]?.role !== 'tool') return i
  }
  return 0
}

/** Candidate start for a suffix worth roughly `recentTokens`. */
export function recentStartForTokens(messages: LlmMessage[], recentTokens: number): number {
  let acc = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m) continue
    acc += estimateMessageTokens([m])
    if (acc >= recentTokens) return i
  }
  return 0
}

/** The next safe cut boundary (user preferred, else non-tool) strictly after `start`. */
function nextUserStart(messages: LlmMessage[], start: number): number {
  for (let i = start + 1; i < messages.length; i += 1) {
    if (messages[i]?.role === 'user') return i
  }
  for (let i = start + 1; i < messages.length; i += 1) {
    if (messages[i]?.role !== 'tool') return i
  }
  return -1
}

function summaryContent(text: string): string {
  return `${SUMMARY_MARKER}\n${text}`
}

/** A folded summary may take at most this share of the window. */
const SUMMARY_CAP_RATIO = 0.25

function buildNext(
  messages: LlmMessage[],
  start: number,
  summary: string,
  contextLimitTokens: number,
  summaryCapOverride?: number,
): { next: LlmMessage[]; olderCount: number; keptRecent: number; summaryBody: string } {
  const older = messages.slice(0, start)
  const recent = messages.slice(start).filter((m) => !isSummaryMessage(m))
  // Capped by TOKENS: the old `ratio * 4` character budget assumed four
  // characters per token, which is exactly wrong for the Chinese summaries this
  // produces (see `clipToTokens`).
  const windowCap = Math.max(0, Math.floor(contextLimitTokens * SUMMARY_CAP_RATIO))
  const cap =
    summaryCapOverride && summaryCapOverride > 0
      ? windowCap > 0
        ? Math.min(windowCap, summaryCapOverride)
        : summaryCapOverride
      : windowCap
  const body = cap > 0 ? clipToTokens(summary, cap) : summary
  return {
    next: [{ role: 'user', content: summaryContent(body) }, ...recent],
    olderCount: older.length,
    keptRecent: recent.length,
    summaryBody: body,
  }
}

export interface ExtractiveCompressOptions {
  /** Usage that triggers a pass (for the automatic path). */
  thresholdTokens: number
  contextLimitTokens: number
  /** Optional precomputed model summary; when absent, build one extractively. */
  modelSummary?: string
  hardLimit?: boolean
  /** Optional pure hook receiving the exact folded slice + summary body before splice. */
  onFolded?: (older: LlmMessage[], summaryBody: string) => void
}

/**
 * The summary text covering `messages[0, end)`.
 *
 * With a model summary, `described` is the boundary that summary was written
 * against. The hard-limit / 90%-target loop may move the split FORWARD from
 * there; messages it steps over were in the suffix and are not in the model
 * summary, so they must be folded in here — otherwise they leave the history
 * without a trace.
 */
function summaryFor(
  messages: LlmMessage[],
  end: number,
  opts: { modelSummary?: string; described: number; budgetTokens: number; hardLimit?: boolean },
): string {
  if (opts.modelSummary === undefined) {
    return summarizeOlderMessages(messages.slice(0, end), {
      budgetTokens: opts.budgetTokens,
    })
  }
  if (end <= opts.described) return opts.modelSummary
  const skipped = messages.slice(opts.described, end).filter((m) => !isSummaryMessage(m))
  const fold =
    skipped.length > 0 ? summarizeOlderMessages(skipped, { budgetTokens: opts.budgetTokens }) : ''
  if (!fold) return opts.modelSummary
  const label = opts.hardLimit
    ? '（硬上限：为压到上限而并入的后段记录）'
    : '（压缩目标：为达到 90% 历史压缩率而并入的后段记录）'
  return `${opts.modelSummary.trim()}\n\n${label}\n${fold}`
}

/** Enforce both the hard window ceiling and the ≥90% non-system-prompt history reduction target. */
function enforceCompactionTarget(
  messages: LlmMessage[],
  initialStart: number,
  before: number,
  contextLimitTokens: number,
  textFor: (end: number) => string,
): {
  start: number
  built: { next: LlmMessage[]; olderCount: number; keptRecent: number; summaryBody: string }
} {
  const hardAt =
    contextLimitTokens > 0 ? Math.floor(contextLimitTokens * HARD_LIMIT_RATIO) : Infinity
  const targetHistory = computeHistoryTargetTokens(before)
  const ceiling = Math.min(hardAt, targetHistory)
  const initialSummaryCap = Math.max(120, Math.floor(targetHistory * 0.65))

  let start = initialStart
  let built = buildNext(messages, start, textFor(start), contextLimitTokens, initialSummaryCap)

  while (estimateMessageTokens(built.next) > ceiling && start < messages.length - 1) {
    const nextStart = nextUserStart(messages, start)
    if (nextStart < 0) break
    start = nextStart
    built = buildNext(messages, start, textFor(start), contextLimitTokens, initialSummaryCap)
  }

  // If still above the 90% target after advancing to the tightest safe tail,
  // shrink the summary cap to fit the remaining headroom cleanly.
  if (estimateMessageTokens(built.next) > ceiling) {
    const recentCost = estimateMessageTokens(built.next.slice(1))
    const tightSummaryCap = Math.max(80, ceiling - recentCost - 16)
    built = buildNext(messages, start, textFor(start), contextLimitTokens, tightSummaryCap)
  }

  return { start, built }
}

/**
 * Synchronous compression: fold older messages into one summary user message,
 * keep a compact recent suffix, and splice the result back into `messages`.
 *
 * Targets ≥90% reduction of non-system-prompt conversation history.
 */
export function compressContextExtractively(
  messages: LlmMessage[],
  opts: ExtractiveCompressOptions,
): CompactReport | null {
  const before = estimateMessageTokens(messages)
  // The automatic path must clear the threshold; the hard limit always runs.
  if (!opts.hardLimit && (opts.contextLimitTokens <= 0 || before <= opts.thresholdTokens)) {
    return null
  }
  if (messages.length <= 2) return null

  const recentTokens = computeRecentBudgetTokens(before)
  const initialStart = safeRecentStart(messages, recentStartForTokens(messages, recentTokens))
  if (initialStart <= 0) return null
  const described = initialStart
  const targetHistory = computeHistoryTargetTokens(before)
  const budgetTokens = Math.min(
    extractiveBudget(opts.contextLimitTokens),
    Math.max(160, Math.floor(targetHistory * 0.6)),
  )
  const textFor = (end: number): string =>
    summaryFor(messages, end, {
      modelSummary: opts.modelSummary,
      described,
      budgetTokens,
      hardLimit: opts.hardLimit,
    })

  const { start, built } = enforceCompactionTarget(
    messages,
    initialStart,
    before,
    opts.contextLimitTokens,
    textFor,
  )

  const after = estimateMessageTokens(built.next)
  if (after >= before) return null
  const olderSlice = messages.slice(0, start)
  opts.onFolded?.(olderSlice, built.summaryBody)
  messages.splice(0, messages.length, ...built.next)
  const historyReductionPct =
    before > 0 ? Math.max(0, Math.min(100, Math.round(((before - after) / before) * 100))) : 0
  return {
    dropped: built.olderCount,
    before,
    after,
    historyBefore: before,
    historyAfter: after,
    historyReductionPct,
    mode: opts.modelSummary ? 'model-summary' : 'extractive',
    hardLimit: opts.hardLimit,
    keptRecent: built.keptRecent,
    olderCount: built.olderCount,
  }
}

export interface ApplyModelSummaryOptions {
  recentStart: number
  contextLimitTokens: number
  hardLimit?: boolean
  /** Optional pure hook receiving the exact folded slice + summary body before splice. */
  onFolded?: (older: LlmMessage[], summaryBody: string) => void
}

/**
 * Apply a completed summary and enforce ≥90% reduction of non-system-prompt
 * conversation history while keeping a legal tool-call suffix.
 */
export function applyModelSummary(
  messages: LlmMessage[],
  summary: string,
  opts: ApplyModelSummaryOptions,
): CompactReport | null {
  if (!summary.trim() || messages.length <= 2) return null
  const before = estimateMessageTokens(messages)
  const initialStart = safeRecentStart(messages, opts.recentStart)
  if (initialStart <= 0) return null
  const described = initialStart
  const targetHistory = computeHistoryTargetTokens(before)
  const budgetTokens = Math.min(
    extractiveBudget(opts.contextLimitTokens),
    Math.max(160, Math.floor(targetHistory * 0.6)),
  )
  const textFor = (end: number): string =>
    summaryFor(messages, end, {
      modelSummary: summary,
      described,
      budgetTokens,
      hardLimit: opts.hardLimit,
    })

  const { start, built } = enforceCompactionTarget(
    messages,
    initialStart,
    before,
    opts.contextLimitTokens,
    textFor,
  )

  const after = estimateMessageTokens(built.next)
  if (after >= before) return null
  const olderSlice = messages.slice(0, start)
  opts.onFolded?.(olderSlice, built.summaryBody)
  messages.splice(0, messages.length, ...built.next)
  const historyReductionPct =
    before > 0 ? Math.max(0, Math.min(100, Math.round(((before - after) / before) * 100))) : 0
  return {
    dropped: built.olderCount,
    before,
    after,
    historyBefore: before,
    historyAfter: after,
    historyReductionPct,
    mode: 'model-summary',
    hardLimit: opts.hardLimit,
    keptRecent: built.keptRecent,
    olderCount: built.olderCount,
  }
}
