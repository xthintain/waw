import type { LlmMessage } from '../llm-provider'
import { llmUserText } from '../llm-provider'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('context-compressor', 'run', 'basic')

/** 压缩产物 token 上限（模型摘要与抽取兜底共用） */
export const MAX_COMPRESS_TOKENS = 10_000

/** 折叠摘要在压缩结果里的标记（模型摘要 / 抽取兜底） */
export const SUMMARY_MARKER = '[上下文压缩]'
export const EXTRACTIVE_MARKER = '[系统 — 上下文自动压缩]'

/**
 * CJK 字符区段：中日韩统一表意文字、假名、谚文与全角标点。
 *
 * 这些字符在现代 tokenizer 里大致 1 字符 = 1 token，而拉丁文约 4 字符/token。
 * 一刀切按 4 字符算会把中文摘要/中文会话估小三倍，于是「10k tokens 上限」实际
 * 允许 40k 个汉字——预算形同虚设（TUI 侧同一估算器已按此修正）。
 */
const CJK_RANGES = new RegExp(
  '[\\u3000-\\u303f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af\\uff00-\\uffef]',
  'g',
)

/** 纯文本 token 估算：CJK 约 1 字符/token，其余约 4 字符/token。 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = text.match(CJK_RANGES)?.length ?? 0
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

/** 估算消息列表的 tokens（文本按 token、图片按字符上限、tool_calls 按 JSON）。 */
export function estimateMessageTokens(messages: LlmMessage[]): number {
  let tokens = 0
  for (const m of messages) {
    if (m.role === 'user') {
      tokens += estimateTokens(llmUserText(m.content))
      if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (p.type === 'image_url') {
            tokens += Math.ceil(Math.min(p.image_url.url.length, 24_000) / 4)
          }
        }
      }
    } else if (m.role === 'tool') {
      tokens += estimateTokens(m.content)
    } else if (m.role === 'assistant') {
      tokens += estimateTokens(m.content ?? '')
      if (m.tool_calls?.length) {
        tokens += estimateTokens(JSON.stringify(m.tool_calls))
      }
    }
  }
  return Math.max(1, tokens)
}

/** 抽取兜底可用的预算：窗口 10%，夹在 600–10k tokens。 */
const EXTRACTIVE_BUDGET_RATIO = 0.1
const EXTRACTIVE_MIN_TOKENS = 600

/** 折叠摘要最多占窗口的比例 */
const SUMMARY_CAP_RATIO = 0.25

/**
 * 折叠单条消息时保留的头尾字符数。
 *
 * 头尾都留：意图/命令通常在开头，报错与「接下来怎么办」在结尾。旧规则只留
 * 头部（用户 160 / 助手 120 / 工具结果 80 字符），系统性地删掉了后半段——
 * 工具失败、测试结论正好在那里。
 */
export const COMPACT_CLIP = {
  userHead: 600,
  userTail: 400,
  assistantHead: 400,
  assistantTail: 200,
  argsHead: 400,
  argsTail: 200,
  resultHead: 300,
  resultTail: 500,
} as const

/** 长文本保留头尾，中间注明省略了多少字符。 */
export function clipAround(text: string, head: number, tail: number): string {
  if (text.length <= head + tail + 24) return text
  return `${text.slice(0, head)} …[省略 ${text.length - head - tail} 字符]… ${text.slice(-tail)}`
}

/** 工具调用 id 的短形式（摘要里只需能对上调用与结果）。 */
export function shortToolId(id: string): string {
  return id.slice(0, 8)
}

/** 是否为压缩产物（模型摘要或抽取兜底）写出的摘要消息。 */
export function isSummaryMessage(m: LlmMessage): m is { role: 'user'; content: string } {
  if (m.role !== 'user' || typeof m.content !== 'string') return false
  return m.content.startsWith(SUMMARY_MARKER) || m.content.startsWith(EXTRACTIVE_MARKER)
}

/** 摘要正文，剥掉外层标记行（避免每折一次嵌套一层标记）。 */
export function stripSummaryMarker(text: string): string {
  if (!text.startsWith(SUMMARY_MARKER) && !text.startsWith(EXTRACTIVE_MARKER)) return text
  const at = text.indexOf('\n')
  return at < 0 ? '' : text.slice(at + 1)
}

/** 给定窗口，抽取兜底可花多少 tokens。 */
export function extractiveBudget(contextLimitTokens: number): number {
  if (contextLimitTokens <= 0) return 4_000
  return Math.min(
    MAX_COMPRESS_TOKENS,
    Math.max(EXTRACTIVE_MIN_TOKENS, Math.round(contextLimitTokens * EXTRACTIVE_BUDGET_RATIO)),
  )
}

/**
 * 按 token 预算截断文本，头尾都保留（头说明处境，尾承载当前状态与待办）。
 *
 * 旧实现把「token 上限」当字符上限乘 4，中文摘要因此能到目标的四倍；改成
 * 走 `estimateTokens` 后，CJK 与拉丁文都按真实量级受限。
 */
export function clipToTokens(text: string, maxTokens: number): string {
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

function extractiveLine(m: LlmMessage): string | null {
  if (m.role === 'user') {
    const text = llmUserText(m.content).replace(/\s+/g, ' ').trim()
    if (!text) return null
    return `用户: ${clipAround(text, COMPACT_CLIP.userHead, COMPACT_CLIP.userTail)}`
  }
  if (m.role === 'assistant') {
    const text = (m.content ?? '').replace(/\s+/g, ' ').trim()
    const parts: string[] = []
    if (text) {
      parts.push(
        `助手: ${clipAround(text, COMPACT_CLIP.assistantHead, COMPACT_CLIP.assistantTail)}`,
      )
    }
    for (const call of m.tool_calls ?? []) {
      // 参数本身就是工作内容：改哪个文件、跑哪条命令、在哪个分支。
      const args = String(call.function.arguments ?? '')
        .replace(/\s+/g, ' ')
        .trim()
      parts.push(
        `工具调用(${shortToolId(call.id)}): ${call.function.name} ` +
          clipAround(args, COMPACT_CLIP.argsHead, COMPACT_CLIP.argsTail),
      )
    }
    return parts.length > 0 ? parts.join('\n') : null
  }
  if (m.role === 'tool') {
    const text = m.content.replace(/\s+/g, ' ').trim()
    return (
      `工具结果(${shortToolId(m.tool_call_id)}): ` +
      clipAround(text, COMPACT_CLIP.resultHead, COMPACT_CLIP.resultTail)
    )
  }
  return null
}

/**
 * 抽取式摘要（无模型摘要时的兜底）。
 *
 * 两条规则防止「每折一次再丢一点」：
 *   · 上一轮摘要**原文透传**——以前它被当成一条 user 消息截到 160 字符，
 *     第二次折叠实测 479 → 154 tokens，刚折进去的内容又丢一次；
 *   · 截断按 **token 预算**，不再固定「最后 40 行」——长会话最旧的约束
 *     （往往就是用户最初的请求）因此不再每折必丢。
 */
export function summarizeOlderMessages(
  older: LlmMessage[],
  opts: { budgetTokens?: number } = {},
): string {
  const budget = Math.max(200, Math.floor(opts.budgetTokens ?? 4_000))
  const carried: string[] = []
  for (const m of older) {
    if (!isSummaryMessage(m)) continue
    const text = stripSummaryMarker(llmUserText(m.content)).trim()
    if (text) carried.push(text)
  }
  let used = estimateTokens(carried.join('\n'))
  const lines: string[] = []
  // 新的优先：预算用尽时先丢最旧的，而不是固定砍掉头部。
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
  return [...carried, ...lines].join('\n').trim() || '（无可用摘要）'
}

export interface CompressContextOptions {
  thresholdTokens: number
  contextLimitTokens: number
  /** 保留最近消息条数（含 tool 轮次） */
  keepRecentMessages?: number
  /**
   * Grok 式 project_instructions（AGENTS.md 全文）。
   * 插在 recent 之前；与 system_reminder 分离。
   */
  agentsMdReminder?: string
  /**
   * Grok 式 post-compact system_reminder（独立 synthetic user）。
   * 插在摘要之后（紧贴下一轮生成）。
   */
  systemReminder?: string
}

export interface CompressContextResult {
  messages: LlmMessage[]
  compressed: boolean
  estimatedTokensBefore: number
  estimatedTokensAfter: number
}

export interface ContextLimitConfig {
  contextTokens: number
  compressThresholdTokens: number
}

export interface ContextDisplayStats {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  /** 按当前阈值估算：历史是否已超过压缩触发线（下一条消息是否会压缩） */
  wouldCompress: boolean
}

/** 按最新模型限制与会话 memory 估算上下文占用（run 结束后刷新 UI 用） */
export function computeContextDisplayStats(
  messages: LlmMessage[],
  limits: ContextLimitConfig,
): ContextDisplayStats {
  const usedTokens = estimateMessageTokens(messages)
  return {
    usedTokens,
    limitTokens: limits.contextTokens,
    thresholdTokens: limits.compressThresholdTokens,
    wouldCompress: usedTokens > limits.compressThresholdTokens,
  }
}

/**
 * 自动压缩上下文：超过 threshold 时保留最近 N 条 + 较早对话摘要。
 * 不额外调用 LLM，避免压缩本身增加延迟与费用。
 *
 * 超出窗口 90% 时**推进切分**（少留原文、多折进摘要），而不是把摘要尾部
 * 一刀切掉：新并入 older 的消息会重新折叠，内容仍在摘要里。
 */
export function compressContextIfNeeded(
  messages: LlmMessage[],
  opts: CompressContextOptions,
): CompressContextResult {
  const before = estimateMessageTokens(messages)
  const keepRecent = opts.keepRecentMessages ?? 8

  if (before <= opts.thresholdTokens || messages.length <= keepRecent + 1) {
    log.debug(
      {
        estimatedTokensBefore: before,
        thresholdTokens: opts.thresholdTokens,
        compressed: false,
        event: 'context.compress.skipped',
      },
      'context compress skipped (under threshold)',
    )
    return {
      messages,
      compressed: false,
      estimatedTokensBefore: before,
      estimatedTokensAfter: before,
    }
  }

  log.info(
    {
      estimatedTokensBefore: before,
      thresholdTokens: opts.thresholdTokens,
      contextLimitTokens: opts.contextLimitTokens,
      keepRecent,
      event: 'context.compress.start',
    },
    'context compress start',
  )

  const agentsMd = opts.agentsMdReminder?.trim()
  const reminder = opts.systemReminder?.trim()
  const budgetTokens = extractiveBudget(opts.contextLimitTokens)
  const build = (keep: number): LlmMessage[] => {
    const older = messages.slice(0, Math.max(0, messages.length - keep))
    const recent = messages.slice(Math.max(0, messages.length - keep))
    const summary = summarizeOlderMessages(older, { budgetTokens })
    // 对齐 grok-build assemble_compacted_history（简化无 user_info / last_query）：
    // agents_md? → recent… → summary → system_reminder?
    return [
      ...(agentsMd ? [{ role: 'user' as const, content: agentsMd }] : []),
      ...recent,
      {
        role: 'user',
        content: `${EXTRACTIVE_MARKER}\n较早 ${older.length} 条消息已折叠为摘要（估算 ${before} tokens > 阈值 ${opts.thresholdTokens}）。\n\n${summary}`,
      },
      ...(reminder ? [{ role: 'user' as const, content: reminder }] : []),
    ]
  }

  const hardAt = opts.contextLimitTokens * 0.9
  let effectiveKeep = keepRecent
  let compressedMessages = build(effectiveKeep)
  let after = estimateMessageTokens(compressedMessages)

  // 推进切分：减少原文条数，多出来的消息交给 summarizeOlderMessages 重新折叠
  // （整段重折），摘要只会变大、不会丢内容。
  while (after > hardAt && effectiveKeep > 1) {
    const nextKeep = Math.max(1, Math.floor(effectiveKeep / 2))
    if (nextKeep === effectiveKeep) break
    effectiveKeep = nextKeep
    compressedMessages = build(effectiveKeep)
    after = estimateMessageTokens(compressedMessages)
  }

  // 摘要本身仍超预算：按 token 截断并保留头尾（不再只留头部）。
  if (after > hardAt) {
    log.warn(
      {
        estimatedTokensAfter: after,
        contextLimitTokens: opts.contextLimitTokens,
        event: 'context.compress.degraded',
      },
      'context compress degraded: truncating summary',
    )
    const summaryIdx = (agentsMd ? 1 : 0) + (messages.length - effectiveKeep)
    const cap = Math.max(200, Math.floor(opts.contextLimitTokens * SUMMARY_CAP_RATIO))
    const summaryMsg = compressedMessages[summaryIdx]
    if (summaryMsg?.role === 'user') {
      compressedMessages[summaryIdx] = {
        role: 'user',
        content: clipToTokens(llmUserText(summaryMsg.content), cap),
      }
    }
    after = estimateMessageTokens(compressedMessages)
  }

  log.info(
    {
      estimatedTokensBefore: before,
      estimatedTokensAfter: after,
      olderCount: messages.length - effectiveKeep,
      compressed: true,
      event: 'context.compress.done',
    },
    'context compress done',
  )

  return {
    messages: compressedMessages,
    compressed: true,
    estimatedTokensBefore: before,
    estimatedTokensAfter: after,
  }
}

export interface ApplyModelSummaryOptions {
  /**
   * 模型摘要覆盖到的边界：任务启动时 `messages[0, described)` 被交给摘要器。
   * 之后的运行可能继续追加消息；边界之前的内容已经在摘要里。
   */
  described: number
  contextLimitTokens: number
  /** post-compact system_reminder，放在摘要之后。 */
  systemReminder?: string
}

export interface ApplyModelSummaryResult {
  messages: LlmMessage[]
  estimatedTokensBefore: number
  estimatedTokensAfter: number
  keptRecent: number
  /** hard-limit 推进切分时，额外折进摘要的消息条数。 */
  foldedCount: number
}

/** 从 `from` 起的第一条 user 消息下标，没有则 -1。 */
function firstUserAtOrAfter(messages: LlmMessage[], from: number): number {
  for (let i = Math.max(0, from); i < messages.length; i += 1) {
    if (messages[i]?.role === 'user') return i
  }
  return -1
}

/** 合法切分点：优先 user 边界，且不落在 tool 消息上（tool 结果与其上方的
 * assistant tool_calls 必须成对，切在中间会产生 provider 拒绝的请求）。 */
function safeSplitAt(messages: LlmMessage[], candidate: number): number {
  if (messages.length === 0) return 0
  const last = messages.length - 1
  const at = Math.max(0, Math.min(candidate, last))
  for (let i = at; i <= last; i += 1) {
    if (messages[i]?.role === 'user') return i
  }
  for (let i = at - 1; i >= 1; i -= 1) {
    if (messages[i]?.role === 'user') return i
  }
  for (let i = at; i <= last; i += 1) {
    if (messages[i]?.role !== 'tool') return i
  }
  return 0
}

/**
 * 应用一次完成的模型摘要：摘要替换 `[0, described)`，之后的消息保持原文。
 *
 * 若摘要 + 保留原文仍超过窗口 90%，推进切分（少留原文）——被跨过的消息
 * **抽取式折进摘要并标注来源**，而不是像以前那样只留最后一条、其余静默消失
 * （实测 55k tokens 的粘贴连同其后的回答一次即丢）。
 */
export function applyModelSummary(
  messages: LlmMessage[],
  summary: string,
  opts: ApplyModelSummaryOptions,
): ApplyModelSummaryResult | null {
  if (!summary.trim() || messages.length <= 1) return null
  const before = estimateMessageTokens(messages)
  const last = messages.length - 1
  const described = Math.max(1, Math.min(Math.floor(opts.described), last))
  const userStart = firstUserAtOrAfter(messages, described)
  // 优先在 described 之后最近的 user 边界切分（不从中间劈开 tool 对）；
  // 找不到就退回旧的合法切分点（可能更早，宁可重复一点摘要，也不丢内容）。
  let start = userStart >= 0 ? userStart : safeSplitAt(messages, described)
  if (start <= 0) return null
  const initialStart = start

  const budgetTokens = extractiveBudget(opts.contextLimitTokens)
  const cap = Math.max(0, Math.floor(opts.contextLimitTokens * SUMMARY_CAP_RATIO))
  const reminder = opts.systemReminder?.trim()
  const foldParts: string[] = []

  const build = (from: number): LlmMessage[] => {
    const fold = foldParts.join('\n\n')
    const body = fold
      ? `${summary.trim()}\n\n（硬上限：为压到上限而并入的后段记录）\n${fold}`
      : summary.trim()
    const capped = cap > 0 ? clipToTokens(body, cap) : body
    return [
      { role: 'user', content: `${SUMMARY_MARKER}\n${capped}` },
      ...(reminder ? [{ role: 'user' as const, content: reminder }] : []),
      ...messages.slice(from),
    ]
  }

  let next = build(start)
  const hardAt = Math.floor(opts.contextLimitTokens * 0.9)
  while (estimateMessageTokens(next) > hardAt && start < last) {
    const advance = firstUserAtOrAfter(messages, start + 1)
    if (advance < 0 || advance > last) break
    const fold = summarizeOlderMessages(messages.slice(start, advance), { budgetTokens })
    if (fold && fold !== '（无可用摘要）') foldParts.push(fold)
    start = advance
    next = build(start)
  }

  const after = estimateMessageTokens(next)
  if (after >= before) return null
  return {
    messages: next,
    estimatedTokensBefore: before,
    estimatedTokensAfter: after,
    keptRecent: messages.length - start,
    foldedCount: start - initialStart,
  }
}
