import type { LlmMessage } from '@desktop/llm-hub/llm-provider'
import { llmUserText } from '@desktop/llm-hub/llm-provider'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('context-compressor', 'run', 'basic')

/** 字符启发式估算 tokens（~4 chars/token，对齐 Codex CLI 轻量估算） */
export function estimateMessageTokens(messages: LlmMessage[]): number {
  let chars = 0
  for (const m of messages) {
    if (m.role === 'user') {
      chars += llmUserText(m.content).length
      if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (p.type === 'image_url') chars += Math.min(p.image_url.url.length, 24_000)
        }
      }
    } else if (m.role === 'tool') {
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

function summarizeOlderMessages(older: LlmMessage[]): string {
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

  const older = messages.slice(0, -keepRecent)
  const recent = messages.slice(-keepRecent)
  const summary = summarizeOlderMessages(older)
  const agentsMd = opts.agentsMdReminder?.trim()
  const reminder = opts.systemReminder?.trim()
  // 对齐 grok-build assemble_compacted_history（简化无 user_info / last_query）：
  // agents_md? → recent… → summary → system_reminder?
  const compressedMessages: LlmMessage[] = [
    ...(agentsMd ? [{ role: 'user' as const, content: agentsMd }] : []),
    ...recent,
    {
      role: 'user',
      content: `[系统 — 上下文自动压缩]\n较早 ${older.length} 条消息已折叠为摘要（估算 ${before} tokens > 阈值 ${opts.thresholdTokens}）。\n\n${summary}`,
    },
    ...(reminder ? [{ role: 'user' as const, content: reminder }] : []),
  ]

  let after = estimateMessageTokens(compressedMessages)
  // 若仍超限，硬截断摘要块（保留 agents_md / recent / system_reminder）
  if (after > opts.contextLimitTokens * 0.9) {
    log.warn(
      {
        estimatedTokensAfter: after,
        contextLimitTokens: opts.contextLimitTokens,
        event: 'context.compress.degraded',
      },
      'context compress degraded: truncating summary',
    )
    const summaryIdx = (agentsMd ? 1 : 0) + recent.length
    const cap = Math.floor(opts.contextLimitTokens * 0.25 * 4)
    const summaryMsg = compressedMessages[summaryIdx]
    if (summaryMsg?.role === 'user') {
      compressedMessages[summaryIdx] = {
        role: 'user',
        content: (summaryMsg.content ?? '').slice(0, cap) + '\n…[摘要截断]',
      }
    }
    after = estimateMessageTokens(compressedMessages)
  }

  log.info(
    {
      estimatedTokensBefore: before,
      estimatedTokensAfter: after,
      olderCount: older.length,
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
