import { randomBytes } from 'node:crypto'
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'

export const PLUGIN_LOG_CAPACITY = 500
export const PLUGIN_LOG_MAX_BYTES = 512 * 1024

export const PLUGIN_LOG_SIDES = ['host', 'ui'] as const
export type PluginLogSide = (typeof PLUGIN_LOG_SIDES)[number]

export const PLUGIN_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type PluginLogLevel = (typeof PLUGIN_LOG_LEVELS)[number]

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
  id?: string
  ts?: number | string
  side: PluginLogSide
  level: PluginLogLevel
  stage: PluginLogStage
  plugin?: string
  message: string
  detail?: string
  durationMs?: number
}

export interface PluginLogFilter {
  side?: PluginLogSide
  level?: PluginLogLevel
  plugin?: string
  stage?: PluginLogStage
  limit?: number
}

export interface PluginLogger {
  log(input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide }): PluginLogEntry
}

export interface PluginLogStore {
  log(input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide }): PluginLogEntry
  ingest(input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide }): PluginLogEntry
  query(filter?: PluginLogFilter): PluginLogEntry[]
  clear(): void
  size(): number
}

export interface CreatePluginLogStoreOptions {
  capacity?: number
  filePath?: string
  maxBytes?: number
}

const MESSAGE_MAX_LEN = 500
const DETAIL_MAX_LEN = 4000
const PLUGIN_NAME_MAX_LEN = 120
const TRUNCATED_SUFFIX = '…[truncated]'

const DATA_URL_RE = /data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+/gi
const X_WAW_TOKEN_RE = /(x-waw-token["']?\s*[:=]\s*["']?)[^\s"',;&)}]+/gi
const AUTHORIZATION_RE =
  /(authorization["']?\s*[:=]\s*["']?(?:(?:bearer|basic)\s+)?)[^\s"',;&)}]+/gi
const BEARER_RE = /\b(bearer\s+)[^\s"',;&)}]+/gi
const QUERY_SECRET_RE = /\b(token|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',;&)}]+/gi
const SK_SECRET_RE = /\bsk-[A-Za-z0-9_-]{12,}/g

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

export function normalizeTimestamp(ts?: number | string): number {
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    return Math.round(ts)
  }
  if (typeof ts === 'string' && ts.trim().length > 0) {
    const parsed = Date.parse(ts)
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed)
    }
  }
  return Date.now()
}

export function sanitizePluginLogText(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(DATA_URL_RE, (match) => `[redacted-data-url; len=${match.length}]`)
    .replace(X_WAW_TOKEN_RE, '$1[REDACTED]')
    .replace(AUTHORIZATION_RE, '$1[REDACTED]')
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(QUERY_SECRET_RE, '$1$2[REDACTED]')
    .replace(SK_SECRET_RE, 'sk-[REDACTED]')
}

export function clipText(text: string, maxLen: number): string {
  if (maxLen <= 0) return ''
  if (text.length <= maxLen) return text
  if (maxLen <= TRUNCATED_SUFFIX.length) return text.slice(0, maxLen)
  return text.slice(0, maxLen - TRUNCATED_SUFFIX.length) + TRUNCATED_SUFFIX
}

export function sanitizePluginLogEntry(input: PluginLogInput, fallbackId: string): PluginLogEntry {
  const id =
    typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : fallbackId
  const ts = normalizeTimestamp(input.ts)
  const side: PluginLogSide = isOneOf(PLUGIN_LOG_SIDES, input.side) ? input.side : 'host'
  const level: PluginLogLevel = isOneOf(PLUGIN_LOG_LEVELS, input.level) ? input.level : 'info'
  const stage: PluginLogStage = isOneOf(PLUGIN_LOG_STAGES, input.stage) ? input.stage : 'runtime'
  const message = clipText(sanitizePluginLogText(String(input.message ?? '')), MESSAGE_MAX_LEN)

  const entry: PluginLogEntry = { id, ts, side, level, stage, message }

  if (typeof input.plugin === 'string') {
    const plugin = input.plugin.trim()
    if (plugin.length > 0) {
      entry.plugin = clipText(sanitizePluginLogText(plugin), PLUGIN_NAME_MAX_LEN)
    }
  }

  if (typeof input.detail === 'string' && input.detail.length > 0) {
    entry.detail = clipText(sanitizePluginLogText(input.detail), DETAIL_MAX_LEN)
  }

  if (
    typeof input.durationMs === 'number' &&
    Number.isFinite(input.durationMs) &&
    input.durationMs >= 0
  ) {
    entry.durationMs = Math.round(input.durationMs)
  }

  return entry
}

function readExistingEntries(filePath: string, capacity: number): PluginLogEntry[] {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return []
    const raw = readFileSync(filePath, 'utf8')
    if (!raw) return []
    const lines = raw.split(/\r?\n/)
    const parsed: PluginLogEntry[] = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim()
      if (!line) continue
      try {
        const obj = JSON.parse(line) as Record<string, unknown> | null
        if (!obj || typeof obj !== 'object' || typeof obj.message !== 'string') continue
        const fallbackId = `backfill-${i}`
        parsed.push(
          sanitizePluginLogEntry(
            {
              id: typeof obj.id === 'string' ? obj.id : undefined,
              ts: typeof obj.ts === 'number' || typeof obj.ts === 'string' ? obj.ts : undefined,
              side: obj.side as PluginLogSide,
              level: obj.level as PluginLogLevel,
              stage: obj.stage as PluginLogStage,
              plugin: typeof obj.plugin === 'string' ? obj.plugin : undefined,
              message: obj.message,
              detail: typeof obj.detail === 'string' ? obj.detail : undefined,
              durationMs: typeof obj.durationMs === 'number' ? obj.durationMs : undefined,
            },
            fallbackId,
          ),
        )
      } catch {
        // 跳过损坏行，不影响其余历史日志回填。
      }
    }
    return parsed.length > capacity ? parsed.slice(-capacity) : parsed
  } catch {
    return []
  }
}

export function createPluginLogStore(opts: CreatePluginLogStoreOptions = {}): PluginLogStore {
  const capacity =
    typeof opts.capacity === 'number' && Number.isFinite(opts.capacity) && opts.capacity >= 1
      ? Math.floor(opts.capacity)
      : PLUGIN_LOG_CAPACITY
  const maxBytes =
    typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes >= 1
      ? Math.floor(opts.maxBytes)
      : PLUGIN_LOG_MAX_BYTES
  const filePath =
    typeof opts.filePath === 'string' && opts.filePath.trim().length > 0 ? opts.filePath : undefined

  const entries: PluginLogEntry[] = filePath ? readExistingEntries(filePath, capacity) : []
  let seq = 0

  const nextId = (side: PluginLogSide): string => {
    seq += 1
    return `${side}-${Date.now().toString(36)}-${seq.toString(36)}-${randomBytes(3).toString('hex')}`
  }

  const persistEntry = (entry: PluginLogEntry): void => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const line = `${JSON.stringify(entry)}\n`
      const lineBytes = Buffer.byteLength(line, 'utf8')
      let stat: ReturnType<typeof statSync> | null = null
      try {
        stat = statSync(filePath)
      } catch {
        stat = null
      }
      if (stat && !stat.isFile()) return
      if (stat && stat.size > 0 && (stat.size >= maxBytes || stat.size + lineBytes > maxBytes)) {
        try {
          renameSync(filePath, `${filePath}.1`)
        } catch {
          try {
            writeFileSync(filePath, '', 'utf8')
          } catch {
            return
          }
        }
      }
      appendFileSync(filePath, line, 'utf8')
    } catch {
      // 文件系统异常绝不阻断插件加载与 HTTP 路由。
    }
  }

  const pushEntry = (
    input: Omit<PluginLogInput, 'side'> & { side?: PluginLogSide },
    defaultSide: PluginLogSide,
  ): PluginLogEntry => {
    const requestedSide: PluginLogSide = isOneOf(PLUGIN_LOG_SIDES, input.side)
      ? input.side
      : defaultSide
    const entry = sanitizePluginLogEntry({ ...input, side: requestedSide }, nextId(requestedSide))
    entries.push(entry)
    if (entries.length > capacity) {
      entries.splice(0, entries.length - capacity)
    }
    persistEntry(entry)
    return entry
  }

  return {
    log(input) {
      return pushEntry(input, 'host')
    },
    ingest(input) {
      return pushEntry(input, 'ui')
    },
    query(filter) {
      const pluginNeedle = filter?.plugin?.trim().toLowerCase() ?? ''
      const matched: PluginLogEntry[] = []
      for (const entry of entries) {
        if (filter?.side && entry.side !== filter.side) continue
        if (filter?.level && entry.level !== filter.level) continue
        if (filter?.stage && entry.stage !== filter.stage) continue
        if (pluginNeedle && !(entry.plugin ?? '').toLowerCase().includes(pluginNeedle)) continue
        matched.push(entry)
      }
      if (filter?.limit !== undefined && Number.isFinite(filter.limit)) {
        const limit = Math.min(capacity, Math.max(1, Math.floor(filter.limit)))
        if (matched.length > limit) {
          return matched.slice(-limit)
        }
      }
      return matched
    },
    clear() {
      entries.length = 0
      if (!filePath) return
      try {
        let stat: ReturnType<typeof statSync> | null = null
        try {
          stat = statSync(filePath)
        } catch {
          stat = null
        }
        if (stat && stat.isFile()) {
          writeFileSync(filePath, '', 'utf8')
        }
      } catch {
        // 忽略清空主文件时的 I/O 错误。
      }
      try {
        const backupPath = `${filePath}.1`
        let backupStat: ReturnType<typeof statSync> | null = null
        try {
          backupStat = statSync(backupPath)
        } catch {
          backupStat = null
        }
        if (backupStat && backupStat.isFile()) {
          unlinkSync(backupPath)
        }
      } catch {
        // 忽略删除轮转备份文件时的 I/O 错误。
      }
    },
    size() {
      return entries.length
    },
  }
}
