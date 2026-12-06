import type { TuiCompactionSummary } from '@waw/shared-types'
import type { CompactionCardData } from '../types'

/** Format a token count cleanly for compact UI badges (`407k`, `56.4k`, `1M`). */
export function formatCompactTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens))
  if (n >= 1_000_000) {
    const m = n / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (n >= 100_000) return `${Math.round(n / 1000)}k`
  if (n >= 1_000) {
    const k = n / 1000
    return `${k >= 10 || Number.isInteger(k) ? Math.round(k) : k.toFixed(1)}k`
  }
  return String(n)
}

function parseTokenToken(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num)) return undefined
  const unit = m[2]?.toLowerCase()
  if (unit === 'm') return Math.round(num * 1_000_000)
  if (unit === 'k') return Math.round(num * 1_000)
  return Math.round(num)
}

/** True when a host meta block represents a context compaction event. */
export function isCompactionMetaBlock(block: {
  err?: boolean
  metaKind?: string
  compaction?: TuiCompactionSummary
  text: string
}): boolean {
  if (block.err) return false
  if (block.metaKind === 'compaction' || Boolean(block.compaction)) return true
  return /已压缩(?:上下文|\s+\d+\s*条)|已达\s*90%\s*硬上限/.test(block.text)
}

/**
 * Parse a structured host compaction payload, or gracefully upgrade a legacy
 * plain-text compaction meta line into structured `CompactionCardData`.
 */
export function compactionFromBlock(input: {
  text: string
  compaction?: TuiCompactionSummary
  id?: string
}): CompactionCardData {
  const id = input.id ?? `cmp-${crypto.randomUUID()}`
  if (input.compaction) {
    return {
      ...input.compaction,
      id,
      ...(input.text ? { text: input.text } : {}),
    }
  }
  const text = input.text.trim()
  const hardLimit = /硬上限/.test(text)
  const manual = /手动|\/compact/.test(text)

  // Hard-limit warning with nothing compressible.
  if (/没有可压缩/.test(text)) {
    return {
      id,
      beforeTokens: 0,
      afterTokens: 0,
      droppedCount: 0,
      mode: 'warning',
      hardLimit: true,
      text,
    }
  }

  const totalMatch = text.match(
    /上下文\s*(\d+(?:\.\d+)?\s*[kKmM]?)\s*→\s*(\d+(?:\.\d+)?\s*[kKmM]?)/,
  )
  const beforeTokens = parseTokenToken(totalMatch?.[1]) ?? 0
  const afterTokens = parseTokenToken(totalMatch?.[2]) ?? 0

  const histMatch = text.match(
    /对话历史\s*[−-]?(\d+)%\s*[（(]\s*(\d+(?:\.\d+)?\s*[kKmM]?)\s*→\s*(\d+(?:\.\d+)?\s*[kKmM]?)\s*[）)]/,
  )
  const historyReductionPct = histMatch?.[1] ? Number(histMatch[1]) : undefined
  const historyBeforeTokens = parseTokenToken(histMatch?.[2])
  const historyAfterTokens = parseTokenToken(histMatch?.[3])

  const limitMatch = text.match(/上限\s*(\d+(?:\.\d+)?\s*[kKmM]?)/)
  const limitTokens = parseTokenToken(limitMatch?.[1])

  const triggerMatch = text.match(/触发\s*(\d+)%/)
  const triggerRatio = triggerMatch?.[1] ? Number(triggerMatch[1]) / 100 : undefined
  const thresholdTokens =
    limitTokens && triggerRatio ? Math.round(limitTokens * triggerRatio) : undefined

  const droppedMsgMatch = text.match(/(?:折叠\s*)?(\d+)\s*条较早消息/)
  const droppedToolMatch = text.match(/已压缩\s*(\d+)\s*条工具结果/)
  const droppedCount = Number(droppedMsgMatch?.[1] ?? droppedToolMatch?.[1] ?? 0) || 0

  const archiveMatch = text.match(/归档\s*([a-zA-Z0-9._-]+)/)
  const archiveId = archiveMatch?.[1]

  const mode: TuiCompactionSummary['mode'] = droppedToolMatch
    ? 'tool-trim'
    : /摘要|较早消息/.test(text)
      ? 'model-summary'
      : 'extractive'

  return {
    id,
    beforeTokens,
    afterTokens,
    ...(historyBeforeTokens !== undefined ? { historyBeforeTokens } : {}),
    ...(historyAfterTokens !== undefined ? { historyAfterTokens } : {}),
    ...(historyReductionPct !== undefined ? { historyReductionPct } : {}),
    ...(limitTokens !== undefined ? { limitTokens } : {}),
    ...(thresholdTokens !== undefined ? { thresholdTokens } : {}),
    droppedCount,
    mode,
    ...(hardLimit ? { hardLimit: true } : {}),
    ...(manual ? { manual: true } : {}),
    ...(archiveId ? { archiveId } : {}),
    text,
  }
}

export interface CompactionCardMetrics {
  tone: 'ok' | 'warn'
  title: string
  modeLabel: string
  badgeLabel: string | null
  savedTokens: number
  overheadTokens: number | null
  overheadPct: number
  keptHistoryPct: number
  reclaimedPct: number
  isWarning: boolean
}

/** Pure view-model calculation for `CompactionCard`. */
export function compactionMetrics(card: CompactionCardData): CompactionCardMetrics {
  const isWarning = card.mode === 'warning'
  const savedTokens = Math.max(0, card.beforeTokens - card.afterTokens)
  const hasHistory =
    typeof card.historyBeforeTokens === 'number' &&
    card.historyBeforeTokens > 0 &&
    typeof card.historyAfterTokens === 'number'
  const historyPct =
    card.historyReductionPct ??
    (hasHistory
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((card.historyBeforeTokens! - card.historyAfterTokens!) / card.historyBeforeTokens!) *
                100,
            ),
          ),
        )
      : undefined)
  const totalPct =
    card.beforeTokens > 0
      ? Math.max(0, Math.min(100, Math.round((savedTokens / card.beforeTokens) * 100)))
      : 0

  const overheadTokens = hasHistory
    ? Math.max(0, card.beforeTokens - card.historyBeforeTokens!)
    : null

  let overheadPct = 0
  let keptHistoryPct = 0
  let reclaimedPct = 0
  if (card.beforeTokens > 0) {
    if (overheadTokens !== null) {
      overheadPct = Math.min(100, (overheadTokens / card.beforeTokens) * 100)
      keptHistoryPct = Math.min(
        Math.max(0, 100 - overheadPct),
        (card.historyAfterTokens! / card.beforeTokens) * 100,
      )
      reclaimedPct = Math.max(0, 100 - overheadPct - keptHistoryPct)
    } else {
      keptHistoryPct = Math.min(100, (card.afterTokens / card.beforeTokens) * 100)
      reclaimedPct = Math.max(0, 100 - keptHistoryPct)
    }
  }

  const baseMode =
    card.mode === 'warning'
      ? '硬上限提醒'
      : card.mode === 'model-summary'
        ? '摘要压缩'
        : card.mode === 'extractive'
          ? '提取压缩'
          : '工具裁剪'
  const modeLabel = card.manual
    ? `手动 · ${baseMode}`
    : card.hardLimit && card.mode !== 'warning'
      ? `硬上限 · ${baseMode}`
      : baseMode

  const badgeLabel = isWarning
    ? '90% 上限'
    : historyPct !== undefined
      ? `历史 −${historyPct}%`
      : totalPct > 0
        ? `释放 ${totalPct}%`
        : null

  return {
    tone: isWarning || card.hardLimit ? 'warn' : 'ok',
    title: isWarning ? '上下文已达硬上限' : '上下文已压缩',
    modeLabel,
    badgeLabel,
    savedTokens,
    overheadTokens,
    overheadPct,
    keptHistoryPct,
    reclaimedPct,
    isWarning,
  }
}
