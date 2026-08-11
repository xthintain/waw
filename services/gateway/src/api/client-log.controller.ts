// Q72 前端错误上报端点：接收前端 logger 在 prod 下发的 error/warn，转发到 pino 聚合。
// @Public：上报发生在登录前（如登录失败）也算合法，不要求 token。
import { Body, Controller, Post } from '@nestjs/common'
import { rootLogger } from '../shared/logger'
import { Public } from '../shared/public.decorator'

interface ClientLogEntry {
  ts?: string
  level?: string
  module?: string
  msg?: string
  requestId?: string
  sessionId?: string
  userId?: string
  [k: string]: unknown
}

const log = rootLogger.child({ source: 'client' })

@Public()
@Controller('api/client-logs')
export class ClientLogController {
  @Post()
  receive(@Body() body: unknown): { ok: true } {
    // 支持单条或批量
    const entries = Array.isArray(body) ? (body as ClientLogEntry[]) : [body as ClientLogEntry]
    for (const e of entries) {
      const lvl = e.level === 'error' ? 'error' : e.level === 'warn' ? 'warn' : 'info'
      log[lvl](
        {
          module: e.module,
          requestId: e.requestId,
          sessionId: e.sessionId,
          userId: e.userId,
          ...stripKnown(e),
        },
        e.msg ?? '(no msg)',
      )
    }
    return { ok: true }
  }
}

function stripKnown(e: ClientLogEntry): Record<string, unknown> {
  const known = new Set(['ts', 'level', 'module', 'msg', 'requestId', 'sessionId', 'userId'])
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(e)) {
    if (!known.has(k)) {
      rest[k] = v
    }
  }
  return rest
}
