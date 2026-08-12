import type { LlmMessage } from '../llm-provider'

/** 字符启发式估算 tokens（~4 chars/token，对齐 Codex CLI 轻量估算） */
export function estimateMessageTokens(messages: LlmMessage[]): number {
  let chars = 0
  for (const m of messages) {
    if (m.role === 'user' || m.role === 'tool') {
      chars += m.content.length
    } else if (m.role === 'assistant') {
      chars += m.content?.length ?? 0
      if (m.tool_calls?.length) {
        chars += JSON.stringify(m.tool_calls).length
      }
    }
  }
  return Math.max(1, Math.ceil(chars / 4))
}

export interface CompressContextOptions {
  thresholdTokens: number
  contextLimitTokens: number
  /** 保留最近消息条数（含 tool 轮次） */
  keepRecentMessages?: number
}

export interface CompressContextResult {
  messages: LlmMessage[]
  compressed: boolean
  estimatedTokensBefore: number
  estimatedTokensAfter: number
}

function summarizeOlderMessages(older: LlmMessage[]): string {
  const lines: string[] = []
  for (const m of older) {
    if (m.role === 'user') {
      const text = m.content.replace(/\s+/g, ' ').trim()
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
  const body = lines.slice(-40).join('\n')
  return body || '（无可用摘要）'
}

/**
 * 自动压缩上下文：超过 threshold 时保留最近 N 条 + 较早对话摘要。
 * 不额外调用 LLM，避免压缩本身增加延迟与费用。
 */
export function compressContextIfNeeded(
  messages: LlmMessage[],
  opts: CompressContextOptions,
): CompressContextResult {
  const before = estimateMessageTokens(messages)
  const keepRecent = opts.keepRecentMessages ?? 8

  if (before <= opts.thresholdTokens || messages.length <= keepRecent + 1) {
    return {
      messages,
      compressed: false,
      estimatedTokensBefore: before,
      estimatedTokensAfter: before,
    }
  }

  const older = messages.slice(0, -keepRecent)
  const recent = messages.slice(-keepRecent)
  const summary = summarizeOlderMessages(older)
  const compressedMessages: LlmMessage[] = [
    {
      role: 'user',
      content: `[系统 — 上下文自动压缩]\n较早 ${older.length} 条消息已折叠为摘要（估算 ${before} tokens > 阈值 ${opts.thresholdTokens}）。\n\n${summary}`,
    },
    ...recent,
  ]

  let after = estimateMessageTokens(compressedMessages)
  // 若摘要仍超限，硬截断摘要块
  if (after > opts.contextLimitTokens * 0.9) {
    const cap = Math.floor(opts.contextLimitTokens * 0.25 * 4)
    compressedMessages[0] = {
      role: 'user',
      content: (compressedMessages[0]!.content ?? '').slice(0, cap) + '\n…[摘要截断]',
    }
    after = estimateMessageTokens(compressedMessages)
  }

  return {
    messages: compressedMessages,
    compressed: true,
    estimatedTokensBefore: before,
    estimatedTokensAfter: after,
  }
}
