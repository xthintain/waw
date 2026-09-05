// 把 bdy-core stderr 的 pino 形 JSON 行收进 @waw/logger（layer=remote）。
// 只透传安全白名单字段；原生 msg 视为不可信上游诊断，做路径/凭据清洗后才记录。
import type { Logger } from 'pino'

const SAFE_FIELDS = [
  'requestId',
  'op',
  'blockId',
  'module',
  'rootId',
  'remoteId',
  'phase',
  'outcome',
  'errorCode',
  'errorKind',
  'providerRequestId',
  'httpStatus',
  'attempt',
  'nextRetryMs',
  'size',
  'part',
  'parts',
  'hasUploadId',
  'ms',
] as const

function safeMessage(value: unknown): string {
  if (typeof value !== 'string') return 'bdy-core'
  return value
    .replace(
      /(access[_-]?token|refresh[_-]?token|authorization|password|secret)\s*[=:]\s*[^\s,;]+/gi,
      '$1=[REDACTED]',
    )
    .replace(/(?:^|\s)(?:\/[^\s"']+)+/g, ' [PATH_REDACTED]')
    .slice(0, 500)
}

export function ingestBdyCoreLogLine(line: string, log: Logger): void {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    const rec = JSON.parse(trimmed) as Record<string, unknown>
    if (typeof rec.level === 'number') {
      const fields: Record<string, unknown> = {
        event: typeof rec.event === 'string' ? rec.event : 'bdy-core.stderr',
      }
      for (const key of SAFE_FIELDS) {
        const value = rec[key]
        if (value !== undefined && value !== null) {
          fields[key === 'module' ? 'childModule' : key] = value
        }
      }
      const msg = safeMessage(rec.msg)
      const n = rec.level
      if (n >= 50) log.error(fields, msg)
      else if (n >= 40) log.warn(fields, msg)
      else log.info(fields, msg)
      return
    }
  } catch {
    // 非 JSON：截断并脱敏后记一行。
  }
  log.warn({ event: 'bdy-core.stderr' }, safeMessage(trimmed))
}
