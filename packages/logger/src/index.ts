// 统一日志系统 @waw/logger（框架无关：不依赖 @nestjs/common）
// 目标：一条 requestId 贯穿全链路，按「层」过滤、按「细节」升降、可开关但默认全开。
// gateway / agent-service / auth-service / workflow worker 共用；前端为独立实现但对齐字段契约。
//
// 环境变量开关（默认全开）：
//   LOG_ENABLED=true|false        总开关；false 时业务日志静默，框架/致命错误保留
//   LOG_LEVEL=trace|debug|info|warn|error|silent
//   LOG_LAYERS=http,llm,run       层白名单，空=全部
//   LOG_DETAIL=none|basic|summary|debug|trace   细节上限，逐层可覆盖 LOG_<LAYER>_DETAIL
//   LOG_FILE=/path/app.log        落盘（pino-roll 轮转）；不配则 stdout
//   LOG_ROTATE=size|daily         size=按 10MB 轮转；daily=按天
//   LOG_SERVICE=gateway|agent|auth|worker   每条日志的 service 字段
import { createRequire } from 'node:module'
import path from 'node:path'
const require = createRequire(import.meta.url)
import pino, { type Logger } from 'pino'

// ---------------------------------------------------------------------------
// 类型与常量
// ---------------------------------------------------------------------------

export type LogLayer =
  'http' | 'ws' | 'llm' | 'run' | 'tool' | 'remote' | 'plugin' | 'workflow' | 'db' | 'auth' | 'sys'

export const LAYERS: readonly LogLayer[] = [
  'http',
  'ws',
  'llm',
  'run',
  'tool',
  'remote',
  'plugin',
  'workflow',
  'db',
  'auth',
  'sys',
] as const

export type LogDetail = 'none' | 'basic' | 'summary' | 'debug' | 'trace'

export const DETAIL_ORDER: Record<LogDetail, number> = {
  none: 0,
  basic: 1,
  summary: 2,
  debug: 3,
  trace: 4,
}

export interface LogFields {
  [k: string]: unknown
}

/** 统一字段契约：每条日志尽量带 service/layer/detail/module/event/requestId */
export interface BaseFields extends LogFields {
  service?: string
  layer?: LogLayer
  detail?: LogDetail
  module?: string
  event?: string
  requestId?: string
}

// ---------------------------------------------------------------------------
// 环境解析
// ---------------------------------------------------------------------------

const str = (v: string | undefined): string | undefined => v?.trim() || undefined

const parseBool = (v: string | undefined, def: boolean): boolean => {
  if (v === undefined) return def
  return v.toLowerCase() === 'true' || v === '1'
}

const VALID_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'] as const
type AnyLevel = (typeof VALID_LEVELS)[number]

const parseLevel = (v: string | undefined): AnyLevel => {
  const s = str(v)?.toLowerCase() as AnyLevel | undefined
  return s && (VALID_LEVELS as readonly string[]).includes(s) ? s : 'info'
}

const parseLayers = (v: string | undefined): Set<LogLayer> | null => {
  const s = str(v)
  if (!s) return null // null = 全部
  const set = new Set<LogLayer>()
  for (const part of s.split(',')) {
    const p = part.trim().toLowerCase()
    if ((LAYERS as readonly string[]).includes(p)) {
      set.add(p as LogLayer)
    }
  }
  return set
}

const parseDetail = (v: string | undefined): LogDetail => {
  const s = str(v)?.toLowerCase() as LogDetail | undefined
  return s && s in DETAIL_ORDER ? s : 'basic'
}

const enabled = parseBool(process.env.LOG_ENABLED, true)
const level = parseLevel(process.env.LOG_LEVEL)
const layerFilter: Set<LogLayer> | null = parseLayers(process.env.LOG_LAYERS)
const service = str(process.env.LOG_SERVICE)

/** 是否允许该层日志（层白名单 + 总开关 + 非 silent） */
export function isLayerEnabled(layer?: LogLayer): boolean {
  if (!enabled || level === 'silent') return false
  if (!layer) return true
  return layerFilter === null || layerFilter.has(layer)
}

/** 该层当前细节上限（逐层覆盖优先，其次 LOG_DETAIL，默认 basic） */
export function detailFor(layer?: LogLayer): LogDetail {
  if (layer) {
    const over = str(process.env[`LOG_${layer.toUpperCase()}_DETAIL`])
    if (over && over.toLowerCase() in DETAIL_ORDER) {
      return over.toLowerCase() as LogDetail
    }
  }
  return parseDetail(process.env.LOG_DETAIL)
}

// ---------------------------------------------------------------------------
// pino 实例（redact 脱敏 + 可选落盘 pino-roll）
// ---------------------------------------------------------------------------

function resolvePrettyTarget(): string | null {
  const searchPaths: Array<string | undefined> = [
    undefined,
    process.cwd(),
    path.join(process.cwd(), 'node_modules'),
  ]
  for (const p of searchPaths) {
    try {
      return p ? require.resolve('pino-pretty', { paths: [p] }) : require.resolve('pino-pretty')
    } catch {
      // pino-pretty 未安装时回退 plain stdout，避免 systemd 启动崩溃
    }
  }
  return null
}

interface TransportOpts {
  target: string
  options: Record<string, unknown>
}

function buildDest(): TransportOpts | undefined {
  const file = str(process.env.LOG_FILE)
  if (!file) return undefined
  const rotate = str(process.env.LOG_ROTATE)?.toLowerCase()
  // pino-roll 作为 pino transport（worker 线程）使用；target 用绝对路径，避免从 @waw/logger 目录解析失败
  const rollTarget = require.resolve('pino-roll')
  const options: Record<string, unknown> = { file, mkdir: true }
  if (rotate === 'daily') {
    options.frequency = 'daily'
  } else {
    options.frequency = 'daily'
    options.size = '10M'
  }
  return { target: rollTarget, options }
}

const dest = buildDest()

/**
 * 日志去向：默认 stdout；子进程/stdio 桥接场景（如 vscode 桌面 agent 的 stdin 驱动）
 * 需把 stdout 让位给业务帧时设 LOG_DEST=stderr，日志改走 process.stderr。
 */
const logDest = str(process.env.LOG_DEST)
const useStderr = logDest !== undefined && logDest.toLowerCase() === 'stderr'

const devPretty = !dest && process.env.NODE_ENV === 'development'
const prettyTarget = devPretty ? resolvePrettyTarget() : null

export const rootLogger: Logger = pino(
  {
    level,
    redact: {
      paths: [
        'token',
        '*.token',
        'accessToken',
        '*.accessToken',
        'access_token',
        '*.access_token',
        'refreshToken',
        '*.refreshToken',
        'refresh_token',
        '*.refresh_token',
        'password',
        '*.password',
        'authorization',
        '*.authorization',
        'cookie',
        '*.cookie',
        'secret',
        '*.secret',
        'secret_key',
        '*.secret_key',
        'app_key',
        '*.app_key',
        'apiKey',
        '*.apiKey',
        'privateKeyPath',
        '*.privateKeyPath',
      ],
      censor: '[REDACTED]',
    },
    ...(service ? { base: { service } } : {}),
    ...(!useStderr && dest
      ? { transport: dest }
      : !useStderr && prettyTarget
        ? {
            transport: {
              target: prettyTarget,
              options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
            },
          }
        : {}),
  },
  useStderr ? process.stderr : undefined,
)

/** 请求级 logger：绑定 requestId（可选 layer/detail），全链路追踪 */
export function requestLogger(
  requestId: string,
  opts?: { layer?: LogLayer; detail?: LogDetail },
): Logger {
  return rootLogger.child({
    requestId,
    ...(opts?.layer ? { layer: opts.layer } : {}),
    ...(opts?.detail ? { detail: opts.detail } : {}),
  })
}

/** 模块级 logger：每条日志带 module（可选 service）。返回 pino child，签名与 pino 一致。 */
export function createLogger(module: string, opts?: { service?: string }): Logger {
  const child = rootLogger.child({ module, ...(opts?.service ? { service: opts.service } : {}) })
  // 总开关过滤：LOG_ENABLED=false / LOG_LEVEL=silent 时业务日志静默（框架/致命错误走 rootLogger 保留）
  return withFilter(child, undefined, undefined)
}

function withFilter(
  child: Logger,
  layer: LogLayer | undefined,
  detail: LogDetail | undefined,
): Logger {
  return new Proxy(child, {
    get: (target, prop, receiver) => {
      const p = String(prop)
      if ((LEVEL_METHODS as readonly string[]).includes(p)) {
        return (...args: unknown[]) => {
          if (!shouldLog(layer, detail)) return
          const fn = target[p as keyof Logger] as unknown as (...a: unknown[]) => void
          return fn.apply(target, args)
        }
      }
      const v = Reflect.get(target, prop, receiver)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

// ---------------------------------------------------------------------------
// 层/细节过滤 logger（Proxy 拦截：不满足 layer/detail 时静默丢弃）
// ---------------------------------------------------------------------------

function shouldLog(layer: LogLayer | undefined, detail: LogDetail | undefined): boolean {
  if (!isLayerEnabled(layer)) return false
  if (detail && DETAIL_ORDER[detail] > DETAIL_ORDER[detailFor(layer)]) return false
  return true
}

const LEVEL_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const

/** 带 layer（必选）与 detail（可选）的过滤 logger；不满足过滤条件时静默丢弃。 */
export function layerLogger(
  module: string,
  layer: LogLayer,
  detail?: LogDetail,
  opts?: { service?: string },
): Logger {
  const child = rootLogger.child({
    module,
    layer,
    ...(detail ? { detail } : {}),
    ...(opts?.service ? { service: opts.service } : {}),
  })
  return withFilter(child, layer, detail)
}

// ---------------------------------------------------------------------------
// NestJS LoggerService 适配（三服务共用；@nestjs/common 已是本包依赖）
// ---------------------------------------------------------------------------

import type { LoggerService } from '@nestjs/common'

export class PinoLoggerService implements LoggerService {
  constructor(private readonly logger: Logger = rootLogger) {}
  log(message: string, context?: string): void {
    this.logger.info({ context }, message)
  }
  error(message: string, trace?: string, context?: string): void {
    this.logger.error({ context, trace }, message)
  }
  warn(message: string, context?: string): void {
    this.logger.warn({ context }, message)
  }
  debug(message: string, context?: string): void {
    this.logger.debug({ context }, message)
  }
  verbose(message: string, context?: string): void {
    this.logger.trace({ context }, message)
  }
}

export const LOG_DEST = 'LOG_DEST'
export const LOG_ENABLED = 'LOG_ENABLED'
export const LOG_LEVEL = 'LOG_LEVEL'
export const LOG_LAYERS = 'LOG_LAYERS'
export const LOG_DETAIL = 'LOG_DETAIL'
export const LOG_SERVICE = 'LOG_SERVICE'

export { LoggingInterceptor } from './http.interceptor.js'
