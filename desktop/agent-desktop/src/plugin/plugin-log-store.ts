/**
 * 桌面 UI 端插件结构化日志 Store。
 *
 * 与宿主端 `tui/src/plugin/plugin-log.ts` 保持契约字段与脱敏口径逐字同构，
 * 但不直接跨端 import（遵循 `scripts/check-boundaries.mjs` 约束）。
 */

export const PLUGIN_LOG_CAPACITY = 500
export const PLUGIN_LOG_MESSAGE_MAX = 500
export const PLUGIN_LOG_DETAIL_MAX = 4000
const PLUGIN_LOG_PLUGIN_MAX = 120
const PENDING_REPORT_CAPACITY = 200
const TRUNCATE_SUFFIX = '…[truncated]'

export const PLUGIN_LOG_SIDES = ['host', 'ui'] as const
export const PLUGIN_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export const PLUGIN_LOG_STAGES = [
  'discover',
  'fetch',
  'resolve',
  'import',
  'eval',
  'mount',
  'extras',
  'control',
  'runtime',
  'unload',
] as const

export type PluginLogSide = (typeof PLUGIN_LOG_SIDES)[number]
export type PluginLogLevel = (typeof PLUGIN_LOG_LEVELS)[number]
export type PluginLogStage = (typeof PLUGIN_LOG_STAGES)[number]

export interface PluginLogEntry {
  id: string
  ts: number
  side: PluginLogSide
  level: PluginLogLevel
  stage: PluginLogStage
  plugin?: string
  message: string
  detail?: string
  durationMs?: number
}

export interface PluginLogInput {
  side: PluginLogSide
  level: PluginLogLevel
  stage: PluginLogStage
  plugin?: string
  message: string
  detail?: string
  durationMs?: number
  ts?: number
  id?: string
}

export type PluginLogReporter = (entry: PluginLogEntry) => Promise<void> | void

const DATA_URL_BASE64_RE = /data:[^\s'",;]*;base64,[A-Za-z0-9+/=_-]*/gi
const AUTH_HEADER_RE =
  /\bAuthorization["']?\s*[:=]\s*(?:Bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;&"'}]+)/gi
const X_WAW_TOKEN_RE = /\bX-WAW-Token["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;&"'}]+)/gi
const BEARER_RE = /\bBearer\s+(?:"[^"]*"|'[^']*'|[^\s,;&"'}]+)/gi
const QUERY_SECRET_RE = /([?&](?:token|api[_-]?key)=)[^&#\s"'<>]+/gi
const KV_SECRET_RE = /\b((?:token|api[_-]?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&"'}]+)/gi
const SK_KEY_RE = /\bsk-[A-Za-z0-9_-]{12,}/g

/**
 * 抹除认证凭据、常见 API Key 与 base64 Data URL，避免敏感信息或大体积载荷进入日志。
 */
export function sanitizePluginLogText(text: string): string {
  if (!text) return ''
  return text
    .replace(DATA_URL_BASE64_RE, (match) => `[redacted-data-url; len=${match.length}]`)
    .replace(AUTH_HEADER_RE, 'Authorization=[REDACTED]')
    .replace(X_WAW_TOKEN_RE, 'X-WAW-Token=[REDACTED]')
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(QUERY_SECRET_RE, '$1[REDACTED]')
    .replace(KV_SECRET_RE, '$1[REDACTED]')
    .replace(SK_KEY_RE, 'sk-[REDACTED]')
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, Math.max(0, maxLen - TRUNCATE_SUFFIX.length))}${TRUNCATE_SUFFIX}`
}

/**
 * 对完整日志条目执行脱敏、字段规整与长度截断。
 */
export function sanitizePluginLogEntry(entry: PluginLogEntry): PluginLogEntry {
  const cleanMessage = truncateText(sanitizePluginLogText(entry.message), PLUGIN_LOG_MESSAGE_MAX)
  const cleanDetail =
    entry.detail !== undefined
      ? truncateText(sanitizePluginLogText(entry.detail), PLUGIN_LOG_DETAIL_MAX)
      : undefined
  const trimmedPlugin = typeof entry.plugin === 'string' ? entry.plugin.trim() : ''
  const cleanPlugin = trimmedPlugin
    ? truncateText(sanitizePluginLogText(trimmedPlugin), PLUGIN_LOG_PLUGIN_MAX)
    : undefined
  const ts = typeof entry.ts === 'number' && Number.isFinite(entry.ts) ? entry.ts : Date.now()

  const out: PluginLogEntry = {
    id: entry.id,
    ts,
    side: entry.side,
    level: entry.level,
    stage: entry.stage,
    message: cleanMessage,
  }
  if (cleanPlugin !== undefined) out.plugin = cleanPlugin
  if (cleanDetail !== undefined) out.detail = cleanDetail
  if (
    typeof entry.durationMs === 'number' &&
    Number.isFinite(entry.durationMs) &&
    entry.durationMs >= 0
  ) {
    out.durationMs = Math.round(entry.durationMs)
  }
  return out
}

let buffer: PluginLogEntry[] = []
let snapshot: PluginLogEntry[] = []
let pendingReport: PluginLogEntry[] = []
let reporter: PluginLogReporter | null = null
let seq = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 单个订阅者异常不影响其他监听者或日志写入
    }
  }
}

function mirrorToConsole(entry: PluginLogEntry): void {
  const prefix = `[plugin:${entry.stage}]${entry.plugin ? ` [${entry.plugin}]` : ''}`
  const msg = `${prefix} ${entry.message}`
  const args: unknown[] = entry.detail !== undefined ? [msg, entry.detail] : [msg]
  switch (entry.level) {
    case 'debug':
      // eslint-disable-next-line no-console -- intentional console mirror for plugin diagnostics
      console.debug(...args)
      break
    case 'info':
      // eslint-disable-next-line no-console -- intentional console mirror for plugin diagnostics
      console.info(...args)
      break
    case 'warn':
      // eslint-disable-next-line no-console -- intentional console mirror for plugin diagnostics
      console.warn(...args)
      break
    case 'error':
      // eslint-disable-next-line no-console -- intentional console mirror for plugin diagnostics
      console.error(...args)
      break
  }
}

function dispatchToReporter(fn: PluginLogReporter, entry: PluginLogEntry): void {
  try {
    const result = fn(entry)
    if (result && typeof (result as PromiseLike<void>).then === 'function') {
      void Promise.resolve(result).catch(() => {})
    }
  } catch {
    // 吞掉 reporter 同步异常，避免影响插件加载或产生递归日志
  }
}

/**
 * 返回不可变数组快照；仅在写入或清空时更换引用，兼容 React `useSyncExternalStore`。
 */
export function getPluginLogs(): PluginLogEntry[] {
  return snapshot
}

export function subscribePluginLogs(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 绑定 UI → Host 的日志上报函数；绑定后会异步 fire-and-forget 冲刷预启动队列。
 */
export function setPluginLogReporter(next: PluginLogReporter | null): void {
  reporter = next
  if (!next || pendingReport.length === 0) return
  const batch = pendingReport.splice(0, pendingReport.length)
  for (const entry of batch) {
    dispatchToReporter(next, entry)
  }
}

/**
 * 写入一条桌面 UI 插件日志：脱敏截断、入环形缓冲区、镜像到 console 并触发上报。
 */
export function logPlugin(
  input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide },
): PluginLogEntry {
  const ts = typeof input.ts === 'number' && Number.isFinite(input.ts) ? input.ts : Date.now()
  const side: PluginLogSide = input.side ?? 'ui'
  const trimmedId = typeof input.id === 'string' ? input.id.trim() : ''
  const id = trimmedId || `${side}-${ts}-${++seq}`

  const entry = sanitizePluginLogEntry({
    id,
    ts,
    side,
    level: input.level,
    stage: input.stage,
    plugin: input.plugin,
    message: input.message,
    detail: input.detail,
    durationMs: input.durationMs,
  })

  if (buffer.length >= PLUGIN_LOG_CAPACITY) {
    buffer = [...buffer.slice(buffer.length - PLUGIN_LOG_CAPACITY + 1), entry]
  } else {
    buffer = [...buffer, entry]
  }
  snapshot = buffer

  mirrorToConsole(entry)

  if (reporter) {
    dispatchToReporter(reporter, entry)
  } else {
    pendingReport.push(entry)
    if (pendingReport.length > PENDING_REPORT_CAPACITY) {
      pendingReport.splice(0, pendingReport.length - PENDING_REPORT_CAPACITY)
    }
  }

  emit()
  return entry
}

/**
 * 清空本地 UI 日志缓冲区与待上报队列。
 */
export function clearPluginUiLogs(): void {
  buffer = []
  pendingReport = []
  snapshot = []
  emit()
}

/**
 * 专供单元测试 `afterEach` 使用：清空缓冲与待冲刷队列，并解绑 reporter。
 */
export function resetPluginLogsForTest(): void {
  reporter = null
  seq = 0
  buffer = []
  pendingReport = []
  snapshot = []
  emit()
}
