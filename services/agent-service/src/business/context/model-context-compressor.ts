// 模型压缩上下文：达阈值时由 LLM（复用会话 active model，走 LlmHubService.stream 同一路由）
// 生成压缩摘要。注入优先级权重指标；产物按 token 截断到 ≤ MAX_COMPRESS_TOKENS，头尾都保留。
// 原抽取式 compressContextIfNeeded 保留为降级路径（模型压缩失败/无 LLM 时回落）。
//
// 这个 prompt 里没有的内容，摘要器再强也留不下来：工具调用只给名字、工具结果只留
// 前 200 字符时，命令参数、文件路径、分支名与藏在输出结尾的报错全部在压缩时消失。
import type { LlmMessage, LlmProvider } from '../llm-provider'
import { llmUserText } from '../llm-provider'
import {
  clipAround,
  clipToTokens,
  COMPACT_CLIP,
  estimateMessageTokens,
  isSummaryMessage,
  MAX_COMPRESS_TOKENS,
  shortToolId,
  stripSummaryMarker,
} from './context-compressor'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('model-context-compressor', 'llm', 'basic')

export { MAX_COMPRESS_TOKENS }

export interface ModelCompressOptions {
  hubModelId?: string
  signal?: AbortSignal
  /** 可选：压缩专用 system 提示（默认内置） */
  systemPrompt?: string
}

/**
 * 优先级权重说明（注入压缩 prompt，作为模型取舍的指向性指标）。
 * 1) 先后顺序：越靠后越重；2) 出现次数：越多越重；3) 用户确定性表达：越肯定越重。
 */
export const COMPRESSION_PRIORITY_GUIDE = `请按以下优先级决定保留/舍弃与压缩权重：
1. 出现先后：越靠后的内容越重要，优先保留与完整表达。
2. 出现次数：同一信息/主题出现次数越多越重要，可合并重复并强化。
3. 用户确定性表达：用户使用「必须/一定/绝对/确定/需要」等肯定表达的内容优先级最高；「可能/或许/如果/大概」等不确定表达可适度压缩。
其余由你自主判断：保留用户当前意图、目标、未解决问题、关键结论、待办；工具输出的冗长内容可概括为要点。`

/**
 * 组装压缩 prompt。
 *
 * 实测（17.5k tokens 折叠段）：旧 prompt 只有 167 tokens、4 条工具事实 0 保留——
 * 工具调用只剩 `工具调用: shell::exec`，结果截到前 200 字符。现在同一样本
 * 1086 tokens、4/4 事实可见：工具调用带参数（头 400 / 尾 200），结果保留
 * 头 300 + 尾 500（报错和结论在结尾）。
 */
export function buildCompressionPrompt(older: LlmMessage[]): string {
  const lines: string[] = []
  for (const m of older) {
    if (m.role === 'user') {
      // 先剥标记行再折叠空白，否则标记行被并进正文、剥不干净。
      const summaryMessage = isSummaryMessage(m)
      const raw = summaryMessage
        ? stripSummaryMarker(llmUserText(m.content))
        : llmUserText(m.content)
      const text = raw.replace(/\s+/g, ' ').trim()
      if (text) {
        // 上一轮摘要是比它更早历史的唯一副本：标注「原样保留」，避免摘要器把它
        // 当成一条普通用户发言再压缩一次。
        lines.push(summaryMessage ? `【上一轮压缩摘要 — 内容原样保留】${text}` : `用户: ${text}`)
      }
    } else if (m.role === 'assistant') {
      const text = (m.content ?? '').replace(/\s+/g, ' ').trim()
      if (text) lines.push(`助手: ${text}`)
      for (const call of m.tool_calls ?? []) {
        const args = String(call.function.arguments ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        lines.push(
          `工具调用(${shortToolId(call.id)}): ${call.function.name} ` +
            clipAround(args, COMPACT_CLIP.argsHead, COMPACT_CLIP.argsTail),
        )
      }
    } else if (m.role === 'tool') {
      const text = m.content.replace(/\s+/g, ' ').trim()
      lines.push(
        `工具结果(${shortToolId(m.tool_call_id)}): ` +
          clipAround(text, COMPACT_CLIP.resultHead, COMPACT_CLIP.resultTail),
      )
    }
  }
  const body = lines.join('\n')
  const inputTokens = estimateMessageTokens(older)
  const targetTokens = Math.max(600, Math.min(MAX_COMPRESS_TOKENS, Math.round(inputTokens * 0.08)))
  return `你是上下文压缩器。下面是较早的一段对话历史（已超过压缩阈值）。请将其压缩为一份保留关键信息的紧凑摘要，作为后续对话的「压缩上下文」。
${COMPRESSION_PRIORITY_GUIDE}
必须原样保留（能写多具体就写多具体，不要改写、不要省略）：
- 用户的目标、约束与明确要求，尤其"必须/不要/一定/只能"这类原话；
- 已经做过的事：改过哪些文件（完整路径）、跑过哪些命令（含关键参数）、在哪个分支上；
- 关键结果与报错原文（报错信息、失败的测试名、关键输出），不要只写"执行失败"；
- 已确定的结论与决策、未解决的问题、待办事项、当前进度。
可以概括：重复的日志、冗长的工具输出、已经完成的中间步骤。

输出要求：
- 用中文，分段清晰，按主题而非按时间流水账。
- 篇幅约为待压缩内容的 5%–8%（约 ${targetTokens} tokens），上限 ${MAX_COMPRESS_TOKENS} tokens。
- 宁可写具体，也不要为了短而丢掉上面"必须原样保留"的内容。
- 只输出压缩后的摘要正文，不要额外解释。

待压缩对话：
${body}`.trim()
}

/**
 * 模型压缩：调 provider.stream（同一路由，temperature/wireFormat 等配置由 provider 侧保证）生成摘要。
 * 收集流式文本 → 按 token（而非字符）截断到 ≤10k，且保留头尾。
 */
export async function modelCompressContext(
  provider: LlmProvider,
  older: LlmMessage[],
  opts: ModelCompressOptions = {},
): Promise<{ summary: string; compressed: boolean; chars: number }> {
  const systemPrompt =
    opts.systemPrompt ??
    `你是一个上下文压缩器。请把用户给出的对话历史压缩为保留关键信息的紧凑摘要（中文），按优先级权重取舍；目标/约束原话、文件路径、命令参数、报错原文与待办必须保留，全文不超过 ${MAX_COMPRESS_TOKENS} tokens。只输出摘要正文。`
  const prompt = buildCompressionPrompt(older)
  let text = ''
  const signal = opts.signal ?? new AbortController().signal
  log.info(
    {
      hubModelId: opts.hubModelId,
      olderCount: older.length,
      event: 'model.compress.start',
    },
    'model compress start',
  )
  try {
    for await (const item of provider.stream(
      [{ role: 'user', content: prompt }],
      signal,
      undefined,
      {
        hubModelId: opts.hubModelId,
        systemPrompt,
      },
    )) {
      if (item.type === 'text') text += item.text
    }
    const trimmed = text.trim()
    if (!trimmed) {
      log.warn(
        { hubModelId: opts.hubModelId, event: 'model.compress.failed', reason: 'empty output' },
        'model compress failed: empty output',
      )
      return { summary: '', compressed: false, chars: 0 }
    }
    // 按 token 截断（CJK ≈1 字符/token；旧的字符上限实际允许四倍体积）。
    const summary = clipToTokens(trimmed, MAX_COMPRESS_TOKENS)
    const truncated = summary !== trimmed
    const chars = estimateMessageTokens([{ role: 'user', content: summary }])
    log.info(
      {
        hubModelId: opts.hubModelId,
        chars,
        truncated,
        event: 'model.compress.done',
      },
      'model compress done',
    )
    return {
      summary,
      compressed: true,
      chars,
    }
  } catch (err) {
    log.error(
      {
        hubModelId: opts.hubModelId,
        err: err instanceof Error ? err.message : String(err),
        event: 'model.compress.failed',
      },
      'model compress failed',
    )
    throw err
  }
}
