// 把 bdy-core stderr 的 pino 形 JSON 行收进 @waw/logger（layer=remote）。
// 只透传契约字段，不把原始 JSON 整包打进日志，避免 token/对话内容泄漏。
import type { Logger } from 'pino'

export function ingestBdyCoreLogLine(line: string, log: Logger): void {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    const rec = JSON.parse(trimmed) as Record<string, unknown>
    if (typeof rec.level === 'number') {
      const fields: Record<string, unknown> = {
        event: typeof rec.event === 'string' ? rec.event : 'bdy-core.stderr',
      }
      if (typeof rec.requestId === 'string') fields.requestId = rec.requestId
      if (typeof rec.op === 'string') fields.op = rec.op
      if (typeof rec.blockId === 'string') fields.blockId = rec.blockId
      if (typeof rec.module === 'string') fields.childModule = rec.module
      const msg = typeof rec.msg === 'string' ? rec.msg : 'bdy-core'
      const n = rec.level
      if (n >= 50) log.error(fields, msg)
      else if (n >= 40) log.warn(fields, msg)
      else log.info(fields, msg)
      return
    }
  } catch {
    // 非 JSON：截断后记一行
  }
  log.warn({ event: 'bdy-core.stderr' }, trimmed.slice(0, 500))
}
