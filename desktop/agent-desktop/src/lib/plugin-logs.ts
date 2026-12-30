/**
 * 插件结构化日志纯工具函数：合并去重、筛选、时间与文本/JSONL 格式化。
 */
import type { PluginLogEntry, PluginLogLevel, PluginLogSide } from '../plugin/plugin-log-store'

export interface PluginLogFilter {
  side?: 'all' | PluginLogSide
  level?: 'all' | PluginLogLevel
  query?: string
}

function pickPreferredEntry(prev: PluginLogEntry, next: PluginLogEntry): PluginLogEntry {
  const prevHasDetail = prev.detail !== undefined && prev.detail.length > 0
  const nextHasDetail = next.detail !== undefined && next.detail.length > 0
  if (prevHasDetail && !nextHasDetail) return prev
  return next
}

/**
 * 合并宿主与 UI 两端日志：按 `id` 去重（优先保留含 `detail` 的记录，否则取后者），
 * 并按 `ts` 升序、同 `ts` 按 `id` 稳定排序。
 */
export function mergePluginLogs(
  hostLogs: readonly PluginLogEntry[],
  uiLogs: readonly PluginLogEntry[],
): PluginLogEntry[] {
  const byId = new Map<string, PluginLogEntry>()
  for (const entry of hostLogs) {
    const existing = byId.get(entry.id)
    byId.set(entry.id, existing ? pickPreferredEntry(existing, entry) : entry)
  }
  for (const entry of uiLogs) {
    const existing = byId.get(entry.id)
    byId.set(entry.id, existing ? pickPreferredEntry(existing, entry) : entry)
  }
  return [...byId.values()].sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts
    if (a.id < b.id) return -1
    if (a.id > b.id) return 1
    return 0
  })
}

/**
 * 按端侧、级别与关键词（忽略大小写匹配 plugin / stage / message / detail）筛选日志。
 */
export function filterPluginLogs(
  logs: readonly PluginLogEntry[],
  filter: PluginLogFilter,
): PluginLogEntry[] {
  const { side, level } = filter
  const q = filter.query?.trim().toLowerCase() ?? ''
  return logs.filter((entry) => {
    if (side && side !== 'all' && entry.side !== side) return false
    if (level && level !== 'all' && entry.level !== level) return false
    if (!q) return true
    return (
      (entry.plugin?.toLowerCase().includes(q) ?? false) ||
      entry.stage.toLowerCase().includes(q) ||
      entry.message.toLowerCase().includes(q) ||
      (entry.detail?.toLowerCase().includes(q) ?? false)
    )
  })
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

/**
 * 将 epoch 毫秒时间戳格式化为本地 `HH:mm:ss.SSS`，无效值回退 `--:--:--.---`。
 */
export function formatPluginLogTime(ts: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '--:--:--.---'
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return '--:--:--.---'
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`
}

/**
 * 格式化为便于人工阅读的多行诊断文本（包含缩进的 `detail`）。
 */
export function formatPluginLogsText(logs: readonly PluginLogEntry[]): string {
  return logs
    .map((entry) => {
      const pluginPart = entry.plugin ? ` [${entry.plugin}]` : ''
      const durationPart = entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : ''
      const header = `${formatPluginLogTime(entry.ts)} [${entry.side}] [${entry.level}] [${entry.stage}]${pluginPart} ${entry.message}${durationPart}`
      if (!entry.detail) return header
      const detailLines = entry.detail
        .split(/\r?\n/)
        .map((line) => `  ${line}`)
        .join('\n')
      return `${header}\n${detailLines}`
    })
    .join('\n')
}

/**
 * 格式化为每条一行的 JSONL 字符串。
 */
export function formatPluginLogsJsonl(logs: readonly PluginLogEntry[]): string {
  return logs.map((entry) => JSON.stringify(entry)).join('\n')
}
