// Q72 前端可观测：结构化 logger（对齐后端 @waw/logger 的 layer/detail 契约）。
// dev 下 pretty 输出到控制台；prod 下按 VITE_LOG_UPLOAD 级别上报后端 /api/client-logs。
// 业务代码禁用裸 console（ESLint no-console），统一走本模块导出的 logger。
// 上下文（requestId/sessionId/userId）由 api / agent-ws / auth.store 注入，自动随每条日志带出。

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

// 最低输出级别：dev 默认 debug（全量），prod 默认 info；可用 VITE_LOG_LEVEL 覆盖
const MIN_LEVEL: Level =
  (import.meta.env.VITE_LOG_LEVEL as Level | undefined) ?? (import.meta.env.DEV ? 'debug' : 'info')

// 层白名单：VITE_LOG_LAYERS=http,llm,run（空=全部）
const LAYER_FILTER: Set<LogLayer> | null = (() => {
  const v = (import.meta.env.VITE_LOG_LAYERS as string | undefined)?.trim()
  if (!v) return null
  const set = new Set<LogLayer>()
  for (const p of v.split(',')) {
    const s = p.trim().toLowerCase() as LogLayer
    if (s) set.add(s)
  }
  return set
})()

// 细节上限：VITE_LOG_DETAIL（默认 basic）；可逐层覆盖 VITE_LOG_<LAYER>_DETAIL
const MIN_DETAIL: LogDetail = (import.meta.env.VITE_LOG_DETAIL as LogDetail | undefined) ?? 'basic'

// 上报级别：prod 下默认 error/warn；VITE_LOG_UPLOAD=info 可提到 info（debug 仍不上报）
const UPLOAD_LEVEL: Level = (import.meta.env.VITE_LOG_UPLOAD as Level | undefined) ?? 'warn'

// 模块级上下文：当前请求/会话/用户。setLogContext 合并更新，不覆盖未传字段。
interface LogContext {
  requestId?: string
  sessionId?: string
  userId?: string
}

let currentContext: LogContext = {}

/** 增量更新日志上下文（合并，不覆盖未传字段）。 */
export function setLogContext(ctx: Partial<LogContext>): void {
  currentContext = { ...currentContext, ...ctx }
}

/** 清空上下文（登出时调用）。 */
export function clearLogContext(): void {
  currentContext = {}
}

/** 读当前上下文（ErrorBoundary 上报时用）。 */
export function getLogContext(): LogContext {
  return { ...currentContext }
}

function layerEnabled(layer?: LogLayer): boolean {
  if (!layer) return true
  return LAYER_FILTER === null || LAYER_FILTER.has(layer)
}

function detailFor(layer?: LogLayer): LogDetail {
  if (layer) {
    const over = (
      import.meta.env[`VITE_LOG_${layer.toUpperCase()}_DETAIL`] as string | undefined
    )?.toLowerCase() as LogDetail | undefined
    if (over && over in DETAIL_ORDER) return over
  }
  return MIN_DETAIL
}

function shouldEmit(
  level: Level,
  layer: LogLayer | undefined,
  detail: LogDetail | undefined,
): boolean {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[MIN_LEVEL]) return false
  if (!layerEnabled(layer)) return false
  if (detail && DETAIL_ORDER[detail] > DETAIL_ORDER[detailFor(layer)]) return false
  return true
}

function emit(level: Level, msg: string, fields: LogFields, module: string): void {
  const layer = fields.layer as LogLayer | undefined
  const detail = fields.detail as LogDetail | undefined
  if (!shouldEmit(level, layer, detail)) {
    return
  }
  const record = {
    ts: new Date().toISOString(),
    level,
    module,
    msg,
    ...currentContext,
    ...fields,
  }

  if (import.meta.env.DEV) {
    // dev：pretty 控制台输出，按级别上色，便于快速定位
    // no-console 规则对 logger 模块本身豁免：这是唯一的 console 出口
    /* eslint-disable no-console */
    const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    /* eslint-enable no-console */
    const tag =
      level === 'error'
        ? '%c[ERROR]%c'
        : level === 'warn'
          ? '%c[WARN]%c'
          : level === 'info'
            ? '%c[INFO]%c'
            : '%c[DBG]%c'
    const head =
      level === 'error'
        ? 'color:#fff;background:#b91c1c;padding:1px 4px;border-radius:3px'
        : level === 'warn'
          ? 'color:#fff;background:#b85c00;padding:1px 4px;border-radius:3px'
          : level === 'info'
            ? 'color:#fff;background:#2563eb;padding:1px 4px;border-radius:3px'
            : 'color:#fff;background:#6b7280;padding:1px 4px;border-radius:3px'
    fn(tag, head, 'color:#6b7280', module, msg, fields)
  } else if (LEVEL_ORDER[level] >= LEVEL_ORDER[UPLOAD_LEVEL]) {
    // prod：达到上报级别才上报后端聚合（Q72 生产前端错误不留在浏览器控制台）
    void reportToBackend(record)
  }
}

async function reportToBackend(record: Record<string, unknown>): Promise<void> {
  try {
    await fetch('/api/client-logs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(record),
      keepalive: true, // 页面卸载时也能发出
    })
  } catch {
    // 上报失败不影响业务，静默
  }
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void
  info(msg: string, fields?: LogFields): void
  warn(msg: string, fields?: LogFields): void
  error(msg: string, fields?: LogFields): void
}

/** 创建模块级 logger，自动带 module 字段。调用方按需在 fields 里带 layer/detail。 */
export function createLogger(module: string): Logger {
  return {
    debug: (msg, fields = {}) => emit('debug', msg, fields, module),
    info: (msg, fields = {}) => emit('info', msg, fields, module),
    warn: (msg, fields = {}) => emit('warn', msg, fields, module),
    error: (msg, fields = {}) => emit('error', msg, fields, module),
  }
}
