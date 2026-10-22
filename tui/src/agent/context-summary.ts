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
import { estimateMessageTokens, type CompactReport } from './context.js'

/** Output cap for a model-written summary. */
export const MAX_COMPRESS_TOKENS = 10_000
export const MAX_COMPRESS_CHARS = MAX_COMPRESS_TOKENS * 4

/** Fraction of the window that forces a synchronous pass inside a run. */
export const HARD_LIMIT_RATIO = 0.9

/** Marker on a user message that represents folded older history. */
export const SUMMARY_MARKER = '[上下文压缩]'
const EXTRACTIVE_MARKER = '[系统 — 上下文自动压缩]'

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

/** Assemble the summarizer prompt. */
export function buildCompressionPrompt(older: LlmMessage[]): string {
  const lines: string[] = []
  for (const m of older) {
    if (m.role === 'user') {
      const text = llmUserText(m.content).replace(/\s+/g, ' ').trim()
      if (text) lines.push(`用户: ${text}`)
    } else if (m.role === 'assistant') {
      const text = (m.content ?? '').replace(/\s+/g, ' ').trim()
      if (text) lines.push(`助手: ${text}`)
      if (m.tool_calls?.length) {
        lines.push(`工具调用: ${m.tool_calls.map((t) => t.function.name).join(', ')}`)
      }
    } else if (m.role === 'tool') {
      const text = m.content.replace(/\s+/g, ' ').trim()
      lines.push(`工具结果: ${text.slice(0, 200)}${text.length > 200 ? '…' : ''}`)
    }
  }
  const body = lines.join('\n')
  return `你是上下文压缩器。下面是较早的一段对话历史（已超过压缩阈值）。请将其压缩为一份保留关键信息的紧凑摘要，作为后续对话的「压缩上下文」。
${COMPRESSION_PRIORITY_GUIDE}
输出要求：
- 用中文，分段清晰；保留用户意图、目标、已确定的结论、未解决问题、待办事项、关键事实。
- 工具调用/结果的冗长内容概括为要点，不逐条复述。
- 全文不超过 ${MAX_COMPRESS_TOKENS} tokens；无下限，能精简就精简。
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
  const summary =
    trimmed.length > MAX_COMPRESS_CHARS
      ? `${trimmed.slice(0, MAX_COMPRESS_CHARS)}\n…[摘要截断]`
      : trimmed
  return {
    summary,
    compressed: true,
    chars: estimateMessageTokens([{ role: 'user', content: summary }]),
  }
}

/** True for a message this module (or the web agent) wrote as a summary. */
export function isSummaryMessage(m: LlmMessage): boolean {
  if (m.role !== 'user' || typeof m.content !== 'string') return false
  return m.content.startsWith(SUMMARY_MARKER) || m.content.startsWith(EXTRACTIVE_MARKER)
}

/** The text a compacted body is replaced with when no model summary exists. */
export function summarizeOlderMessages(older: LlmMessage[]): string {
  const lines: string[] = []
  for (const m of older) {
    if (m.role === 'user') {
      const text = llmUserText(m.content).replace(/\s+/g, ' ').trim()
      if (text) lines.push(`用户: ${text.slice(0, 160)}${text.length > 160 ? '…' : ''}`)
    } else if (m.role === 'assistant') {
      const text = (m.content ?? '').replace(/\s+/g, ' ').trim()
      if (text) lines.push(`助手: ${text.slice(0, 120)}${text.length > 120 ? '…' : ''}`)
      if (m.tool_calls?.length) {
        lines.push(`工具调用: ${m.tool_calls.map((t) => t.function.name).join(', ')}`)
      }
    } else if (m.role === 'tool') {
      const text = m.content.replace(/\s+/g, ' ').trim()
      lines.push(
        `工具结果(${m.tool_call_id.slice(0, 8)}): ${text.slice(0, 80)}${text.length > 80 ? '…' : ''}`,
      )
    }
  }
  return lines.slice(-40).join('\n') || '（无可用摘要）'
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
  // Otherwise the nearest user before it. Index 0 is a last resort: starting
  // there would fold nothing and make the pass a no-op.
  for (let i = at - 1; i >= 1; i -= 1) {
    if (messages[i]?.role === 'user') return i
  }
  // No user boundary at all (all tool/assistant): start on a non-tool message.
  for (let i = at; i <= last; i += 1) {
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

/** The next user boundary strictly after `start`, or -1 when there is none. */
function nextUserStart(messages: LlmMessage[], start: number): number {
  for (let i = start + 1; i < messages.length; i += 1) {
    if (messages[i]?.role === 'user') return i
  }
  return -1
}

function summaryContent(text: string): string {
  return `${SUMMARY_MARKER}\n${text}`
}

function buildNext(
  messages: LlmMessage[],
  start: number,
  summary: string,
  contextLimitTokens: number,
): { next: LlmMessage[]; olderCount: number; keptRecent: number } {
  const older = messages.slice(0, start)
  const recent = messages.slice(start).filter((m) => !isSummaryMessage(m))
  const cap = Math.max(0, Math.floor(contextLimitTokens * 0.25 * 4))
  const body =
    cap > 0 ? summary.slice(0, cap) + (summary.length > cap ? '\n…[摘要截断]' : '') : summary
  return {
    next: [{ role: 'user', content: summaryContent(body) }, ...recent],
    olderCount: older.length,
    keptRecent: recent.length,
  }
}

export interface ExtractiveCompressOptions {
  /** Usage that triggers a pass (for the automatic path). */
  thresholdTokens: number
  contextLimitTokens: number
  /** Optional precomputed model summary; when absent, build one extractively. */
  modelSummary?: string
  hardLimit?: boolean
}

/**
 * Synchronous compression: fold older messages into one summary user message,
 * keep a recent suffix, and splice the result back into `messages`.
 *
 * Used for the 90% hard limit and as the fallback when the model summary fails.
 */
export function compressContextExtractively(
  messages: LlmMessage[],
  opts: ExtractiveCompressOptions,
): CompactReport | null {
  const before = estimateMessageTokens(messages)
  const hardAt = Math.floor(opts.contextLimitTokens * HARD_LIMIT_RATIO)
  // The automatic path must clear the threshold; the hard limit always runs.
  if (!opts.hardLimit && (opts.contextLimitTokens <= 0 || before <= opts.thresholdTokens)) {
    return null
  }
  if (messages.length <= 2) return null

  const recentTokens = Math.max(1, Math.floor(opts.contextLimitTokens * 0.2))
  let start = safeRecentStart(messages, recentStartForTokens(messages, recentTokens))
  if (start <= 0) return null

  let built = buildNext(
    messages,
    start,
    opts.modelSummary ?? summarizeOlderMessages(messages.slice(0, start)),
    opts.contextLimitTokens,
  )
  // If the summary itself is still too large, drop more of the suffix (at user
  // boundaries) until the hard limit is respected. This is the hard-limit
  // escape hatch; normal passes stop at the target above.
  while (estimateMessageTokens(built.next) > hardAt && start < messages.length - 1) {
    const nextStart = nextUserStart(messages, start)
    if (nextStart < 0) break
    start = nextStart
    built = buildNext(
      messages,
      start,
      opts.modelSummary ?? summarizeOlderMessages(messages.slice(0, start)),
      opts.contextLimitTokens,
    )
  }

  const after = estimateMessageTokens(built.next)
  if (after >= before) return null
  messages.splice(0, messages.length, ...built.next)
  return {
    dropped: built.olderCount,
    before,
    after,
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
}

/**
 * Apply a completed background summary. `recentStart` was captured when the
 * task started; it is re-validated against the current array so a history that
 * grew (or was already compacted) cannot be split illegally.
 */
export function applyModelSummary(
  messages: LlmMessage[],
  summary: string,
  opts: ApplyModelSummaryOptions,
): CompactReport | null {
  if (!summary.trim() || messages.length <= 2) return null
  const before = estimateMessageTokens(messages)
  const hardAt = Math.floor(opts.contextLimitTokens * HARD_LIMIT_RATIO)
  let start = safeRecentStart(messages, opts.recentStart)
  if (start <= 0) return null

  let built = buildNext(messages, start, summary, opts.contextLimitTokens)
  while (estimateMessageTokens(built.next) > hardAt && start < messages.length - 1) {
    const nextStart = nextUserStart(messages, start)
    if (nextStart < 0) break
    start = nextStart
    built = buildNext(messages, start, summary, opts.contextLimitTokens)
  }

  const after = estimateMessageTokens(built.next)
  if (after >= before) return null
  messages.splice(0, messages.length, ...built.next)
  return {
    dropped: built.olderCount,
    before,
    after,
    mode: 'model-summary',
    hardLimit: opts.hardLimit,
    keptRecent: built.keptRecent,
    olderCount: built.olderCount,
  }
}
