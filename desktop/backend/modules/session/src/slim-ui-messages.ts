// UI 消息 wire 瘦身：窗口切片 + 截断工具结果，减小 memory_sync / history_page 体积。
// 不改 PG/Redis 落盘；仅序列化到客户端前处理。
import type {
  CallToolResult,
  SessionAssistantBlock,
  SessionMessage,
  SessionToolRun,
} from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('slim-ui-messages', 'run', 'basic')

export const DEFAULT_CHAT_HISTORY_WINDOW = 60
export const DEFAULT_CHAT_TOOL_RESULT_MAX_CHARS = 2000
export const DEFAULT_CHAT_HISTORY_PAGE = 40

export function resolveHistoryWindow(
  limit: number | undefined,
  fallback = DEFAULT_CHAT_HISTORY_WINDOW,
): number {
  if (limit == null || !Number.isFinite(limit)) return fallback
  return Math.max(1, Math.min(500, Math.floor(limit)))
}

/** 取最近 window 条；hasMoreOlder = 前面还有更早消息。 */
export function sliceUiMessagesWindow(
  all: SessionMessage[],
  windowSize: number,
): { messages: SessionMessage[]; hasMoreOlder: boolean; totalCount: number } {
  const totalCount = all.length
  if (totalCount <= windowSize) {
    return { messages: all, hasMoreOlder: false, totalCount }
  }
  return {
    messages: all.slice(totalCount - windowSize),
    hasMoreOlder: true,
    totalCount,
  }
}

/** 加载 beforeMessageId 之前的一页（不含锚点），时间序旧→新。 */
export function sliceUiMessagesBefore(
  all: SessionMessage[],
  beforeMessageId: string,
  pageSize: number,
): { messages: SessionMessage[]; hasMoreOlder: boolean } {
  const idx = all.findIndex((m) => m.id === beforeMessageId)
  if (idx <= 0) {
    return { messages: [], hasMoreOlder: false }
  }
  const start = Math.max(0, idx - pageSize)
  return {
    messages: all.slice(start, idx),
    hasMoreOlder: start > 0,
  }
}

function slimToolResult(
  result: CallToolResult | undefined,
  maxChars: number,
): { result?: CallToolResult; truncated: boolean } {
  if (!result) return { truncated: false }
  let truncated = false
  let used = 0
  const content: CallToolResult['content'] = []
  for (const part of result.content) {
    if (part.type === 'json') {
      const raw = JSON.stringify(part.json)
      if (used >= maxChars) {
        truncated = true
        continue
      }
      if (raw.length + used > maxChars) {
        const remain = Math.max(0, maxChars - used)
        content.push({
          type: 'text',
          text: `${raw.slice(0, remain)}\n…(truncated)`,
        })
        used = maxChars
        truncated = true
        break
      }
      content.push(part)
      used += raw.length
      continue
    }
    if (used >= maxChars) {
      truncated = true
      continue
    }
    if (part.text.length + used > maxChars) {
      const remain = Math.max(0, maxChars - used)
      content.push({ type: 'text', text: `${part.text.slice(0, remain)}\n…(truncated)` })
      used = maxChars
      truncated = true
      break
    }
    content.push(part)
    used += part.text.length
  }
  if (!truncated) return { result, truncated: false }
  return {
    truncated: true,
    result: {
      ...result,
      content: content.length > 0 ? content : [{ type: 'text', text: '…(truncated)' }],
    },
  }
}

function slimToolRun(run: SessionToolRun, maxChars: number): SessionToolRun {
  const { result, truncated } = slimToolResult(run.result, maxChars)
  if (!truncated) return run
  return { ...run, result, truncated: true }
}

function slimBlock(block: SessionAssistantBlock, maxChars: number): SessionAssistantBlock {
  if (block.kind !== 'tool') return block
  return { kind: 'tool', run: slimToolRun(block.run, maxChars) }
}

export function slimUiMessagesForWire(
  messages: SessionMessage[],
  maxToolChars = DEFAULT_CHAT_TOOL_RESULT_MAX_CHARS,
): SessionMessage[] {
  return messages.map((m) => {
    if (!m.blocks?.length) return m
    let changed = false
    const blocks = m.blocks.map((b) => {
      const next = slimBlock(b, maxToolChars)
      if (next !== b) changed = true
      return next
    })
    return changed ? { ...m, blocks } : m
  })
}

export function prepareUiMessagesForWire(
  all: SessionMessage[],
  opts?: { limit?: number; maxToolChars?: number },
): {
  messages: SessionMessage[]
  hasMoreOlder: boolean
  totalCount: number
} {
  const windowSize = resolveHistoryWindow(opts?.limit)
  const sliced = sliceUiMessagesWindow(all, windowSize)
  const messages = slimUiMessagesForWire(sliced.messages, opts?.maxToolChars)
  log.debug(
    { totalCount: sliced.totalCount, windowSize, hasMoreOlder: sliced.hasMoreOlder },
    'slim.prepareUiMessagesForWire',
  )
  return {
    messages,
    hasMoreOlder: sliced.hasMoreOlder,
    totalCount: sliced.totalCount,
  }
}
