// 前端结构化日志：业务日志、全局浏览器异常与可选的测试环境上报共用这一出口。
// 用户/会话是长期上下文；requestId 必须由每条请求日志显式携带，避免并发覆盖。

export type Level = 'debug' | 'info' | 'warn' | 'error'

export type LogLayer =
  'http' | 'ws' | 'llm' | 'run' | 'tool' | 'remote' | 'plugin' | 'workflow' | 'db' | 'auth' | 'sys'

export type LogDetail = 'none' | 'basic' | 'summary' | 'debug' | 'trace'

export interface LogFields {
  [k: string]: unknown
}

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const DETAIL_ORDER: Record<LogDetail, number> = {
  none: 0,
  basic: 1,
  summary: 2,
  debug: 3,
  trace: 4,
}

const MIN_LEVEL: Level =
  (import.meta.env.VITE_LOG_LEVEL as Level | undefined) ?? (import.meta.env.DEV ? 'debug' : 'info')
const LAYER_FILTER: Set<LogLayer> | null = (() => {
  const v = (import.meta.env.VITE_LOG_LAYERS as string | undefined)?.trim()
  if (!v) return null
  return new Set(
    v
      .split(',')
      .map((p) => p.trim().toLowerCase() as LogLayer)
      .filter(Boolean),
  )
})()
const MIN_DETAIL: LogDetail = (import.meta.env.VITE_LOG_DETAIL as LogDetail | undefined) ?? 'basic'
const UPLOAD_LEVEL: Level = (import.meta.env.VITE_LOG_UPLOAD as Level | undefined) ?? 'warn'
// 8787 编排器显式开启；普通 Vite 开发不会意外把全部控制台日志上传。
const REPORT_IN_DEV = import.meta.env.VITE_LOG_REPORT_IN_DEV === '1'

interface LogContext {
  sessionId?: string
  userId?: string
}

let currentContext: LogContext = {}

export function setLogContext(ctx: Partial<LogContext>): void {
  currentContext = { ...currentContext, ...ctx }
}

export function clearLogContext(): void {
  currentContext = {}
}

export function getLogContext(): LogContext {
  return { ...currentContext }
}

function layerEnabled(layer?: LogLayer): boolean {
  return !layer || LAYER_FILTER === null || LAYER_FILTER.has(layer)
}

function detailFor(layer?: LogLayer): LogDetail {
  if (layer) {
    const override = import.meta.env[`VITE_LOG_${layer.toUpperCase()}_DETAIL`] as string | undefined
    const detail = override?.toLowerCase() as LogDetail | undefined
    if (detail && detail in DETAIL_ORDER) return detail
  }
  return MIN_DETAIL
}

function shouldEmit(level: Level, layer?: LogLayer, detail?: LogDetail): boolean {
  return (
    LEVEL_ORDER[level] >= LEVEL_ORDER[MIN_LEVEL] &&
    layerEnabled(layer) &&
    (!detail || DETAIL_ORDER[detail] <= DETAIL_ORDER[detailFor(layer)])
  )
}

function shouldUpload(level: Level): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[UPLOAD_LEVEL] && (!import.meta.env.DEV || REPORT_IN_DEV)
}

export interface LogRecord {
  ts: string
  level: Level
  module: string
  msg: string
  [k: string]: unknown
}

const RING_MAX = 200
const logRing: LogRecord[] = []
const logListeners = new Set<(records: readonly LogRecord[]) => void>()

function notifyLogListeners(): void {
  const snapshot = logRing.slice()
  for (const listener of logListeners) listener(snapshot)
}

export function getRecentLogs(): LogRecord[] {
  return logRing.slice()
}

export function subscribeLogs(listener: (records: readonly LogRecord[]) => void): () => void {
  logListeners.add(listener)
  listener(logRing.slice())
  return () => {
    logListeners.delete(listener)
  }
}

export function resetLogRingForTests(): void {
  logRing.length = 0
  notifyLogListeners()
}

function emit(level: Level, msg: string, fields: LogFields, module: string): void {
  const layer = fields.layer as LogLayer | undefined
  const detail = fields.detail as LogDetail | undefined
  const record: LogRecord = {
    ts: new Date().toISOString(),
    level,
    module,
    msg,
    ...currentContext,
    ...fields,
  }
  logRing.push(record)
  if (logRing.length > RING_MAX) logRing.splice(0, logRing.length - RING_MAX)
  notifyLogListeners()
  if (!shouldEmit(level, layer, detail)) return

  if (import.meta.env.DEV) {
    /* eslint-disable no-console */
    const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    /* eslint-enable no-console */
    fn(`[${level.toUpperCase()}]`, module, msg, fields)
  }
  if (shouldUpload(level)) void reportToBackend(record)
}

async function reportToBackend(record: Record<string, unknown>): Promise<void> {
  try {
    await fetch('/api/client-logs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(record),
      keepalive: true,
    })
  } catch {
    // 上报失败不可递归写日志或影响业务。
  }
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void
  info(msg: string, fields?: LogFields): void
  warn(msg: string, fields?: LogFields): void
  error(msg: string, fields?: LogFields): void
}

export function createLogger(module: string): Logger {
  return {
    debug: (msg, fields = {}) => emit('debug', msg, fields, module),
    info: (msg, fields = {}) => emit('info', msg, fields, module),
    warn: (msg, fields = {}) => emit('warn', msg, fields, module),
    error: (msg, fields = {}) => emit('error', msg, fields, module),
  }
}

function errorFields(reason: unknown): LogFields {
  if (reason instanceof Error) return { err: reason.message, stack: reason.stack?.slice(0, 8_000) }
  return { err: String(reason).slice(0, 4_000) }
}

// 安装一次全局桥接器。React ErrorBoundary 无法覆盖这里的三类浏览器错误。
export function installGlobalErrorReporting(): void {
  if (typeof window === 'undefined' || window.__wawGlobalErrorReportingInstalled) return
  window.__wawGlobalErrorReportingInstalled = true
  const log = createLogger('browser')
  window.addEventListener(
    'error',
    (event) => {
      const target = event.target
      if (target instanceof Window) {
        log.error('browser.error', {
          layer: 'sys',
          detail: 'basic',
          event: 'browser.error',
          ...errorFields(event.error ?? event.message),
          source: event.filename,
          line: event.lineno,
          column: event.colno,
          route: location.pathname,
        })
        return
      }
      const resource =
        target instanceof HTMLLinkElement
          ? target.href
          : target instanceof HTMLScriptElement || target instanceof HTMLImageElement
            ? target.src
            : undefined
      log.error('browser.resource_error', {
        layer: 'sys',
        detail: 'basic',
        event: 'browser.resource_error',
        resource: resource ? resource.split('?')[0] : undefined,
        tag: target instanceof Element ? target.tagName : undefined,
        route: location.pathname,
      })
    },
    true,
  )
  window.addEventListener('unhandledrejection', (event) => {
    log.error('browser.unhandled_rejection', {
      layer: 'sys',
      detail: 'basic',
      event: 'browser.unhandled_rejection',
      ...errorFields(event.reason),
      route: location.pathname,
    })
  })
}

declare global {
  interface Window {
    __wawGlobalErrorReportingInstalled?: boolean
  }
}
