// 模型压缩上下文：达阈值时由 LLM（复用会话 active model，走 LlmHubService.stream 同一路由）
// 生成压缩摘要。注入优先级权重指标；产物全长 ≤ MAX_COMPRESS_TOKENS，不设下限。
// 原抽取式 compressContextIfNeeded 保留为降级路径（模型压缩失败/无 LLM 时回落）。
import type { LlmMessage, LlmProvider } from '@desktop/llm-hub/llm-provider'
import { llmUserText } from '@desktop/llm-hub/llm-provider'
import { estimateMessageTokens } from './context-compressor'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('model-context-compressor', 'llm', 'basic')

/** 压缩产物全长上限（tokens），不设下限 */
export const MAX_COMPRESS_TOKENS = 10_000

export interface ModelCompressOptions {
  hubModelId?: string
  signal?: AbortSignal
  /** 可选：压缩专用 system 提示（默认内置） */
  systemPrompt?: string
}

/** 压缩摘要默认产物上限（字符，按 ~4 chars/token 换算 10k） */
const MAX_COMPRESS_CHARS = MAX_COMPRESS_TOKENS * 4

/**
 * 优先级权重说明（注入压缩 prompt，作为模型取舍的指向性指标）。
 * 1) 先后顺序：越靠后越重；2) 出现次数：越多越重；3) 用户确定性表达：越肯定越重。
 */
export const COMPRESSION_PRIORITY_GUIDE = `请按以下优先级决定保留/舍弃与压缩权重：
1. 出现先后：越靠后的内容越重要，优先保留与完整表达。
2. 出现次数：同一信息/主题出现次数越多越重要，可合并重复并强化。
3. 用户确定性表达：用户使用「必须/一定/绝对/确定/需要」等肯定表达的内容优先级最高；「可能/或许/如果/大概」等不确定表达可适度压缩。
其余由你自主判断：保留用户当前意图、目标、未解决问题、关键结论、待办；工具输出的冗长内容可概括为要点。`

/** 组装压缩 prompt。 */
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
 * 模型压缩：调 provider.stream（同一路由，temperature/wireFormat 等配置由 provider 侧保证）生成摘要。
 * 收集流式文本 → 截断到 ≤10k tokens。
 */
export async function modelCompressContext(
  provider: LlmProvider,
  older: LlmMessage[],
  opts: ModelCompressOptions = {},
): Promise<{ summary: string; compressed: boolean; chars: number }> {
  const systemPrompt =
    opts.systemPrompt ??
    `你是一个上下文压缩器。请把用户给出的对话历史压缩为保留关键信息的紧凑摘要（中文），按优先级权重取舍，全文不超过 ${MAX_COMPRESS_TOKENS} tokens。只输出摘要正文。`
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
    // 截断到 ≤10k tokens（字符估算）
    let summary = trimmed
    let truncated = false
    if (summary.length > MAX_COMPRESS_CHARS) {
      summary = summary.slice(0, MAX_COMPRESS_CHARS) + '\n…[摘要截断]'
      truncated = true
    }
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
