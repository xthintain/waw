// 客户端错误聚合：允许登录前的匿名错误上报，但严格限制字段、大小与频率。
// 已登录请求的 userId 永远由服务端 JWT 推导，客户端传值不被信任。
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { rootLogger } from '../shared/logger'
import { Public } from '../shared/public.decorator'
import { JwtVerifier } from '../business/jwt-verifier'

const log = rootLogger.child({ source: 'client' })
const MAX_BATCH = 20
const MAX_TEXT = 4_000
const MAX_STACK = 8_000
const MAX_EVENTS = 200
const RATE_WINDOW_MS = 60_000
const RATE_LIMIT = 60

type ClientLevel = 'warn' | 'error'

interface ClientLogInput {
  ts?: unknown
  level?: unknown
  module?: unknown
  msg?: unknown
  requestId?: unknown
  sessionId?: unknown
  event?: unknown
  err?: unknown
  stack?: unknown
  route?: unknown
  source?: unknown
  resource?: unknown
  line?: unknown
  column?: unknown
  tag?: unknown
}

interface ClientLogEvent {
  ts: string
  level: ClientLevel
  module: string
  msg: string
  requestId?: string
  sessionId?: string
  userId?: string
  event?: string
  err?: string
  stack?: string
  route?: string
  source?: string
  resource?: string
  line?: number
  column?: number
  tag?: string
}

interface RateBucket {
  startedAt: number
  count: number
}

@Controller('api/client-logs')
export class ClientLogController {
  private readonly recent: ClientLogEvent[] = []
  private readonly rates = new Map<string, RateBucket>()

  constructor(private readonly verifier: JwtVerifier) {}

  // 登录页错误也需要可诊断，因此保持 public；认证成功时覆盖不可信 userId。
  @Public()
  @Post()
  receive(
    @Body() body: unknown,
    @Headers('authorization') authorization: string | undefined,
    @Req() req: FastifyRequest,
  ): { ok: true; accepted: number } {
    const rawEntries = Array.isArray(body) ? body : [body]
    if (rawEntries.length === 0 || rawEntries.length > MAX_BATCH) {
      throw new HttpException(
        'client log batch must contain 1-20 entries',
        HttpStatus.TOO_MANY_REQUESTS,
      )
    }
    this.consumeRate(this.clientKey(req))
    const userId = this.verifiedUserId(authorization)
    let accepted = 0
    for (const raw of rawEntries) {
      const entry = normalize(raw, userId)
      if (!entry) continue
      this.recent.push(entry)
      if (this.recent.length > MAX_EVENTS) this.recent.splice(0, this.recent.length - MAX_EVENTS)
      const pinoLevel = entry.level === 'error' ? 'error' : 'warn'
      log[pinoLevel]({ ...entry }, entry.msg)
      accepted++
    }
    return { ok: true, accepted }
  }

  // 默认 JWT guard 生效：只允许查看本人近期浏览器错误，避免日志成为横向数据源。
  @Get()
  list(@Req() req: FastifyRequest): { events: ClientLogEvent[] } {
    const userId = req.user!.sub
    return { events: this.recent.filter((event) => event.userId === userId) }
  }

  private verifiedUserId(authorization?: string): string | undefined {
    if (!authorization?.startsWith('Bearer ')) return undefined
    try {
      return this.verifier.verify(authorization.slice(7)).sub
    } catch {
      return undefined
    }
  }

  private clientKey(req: FastifyRequest): string {
    return req.user?.sub ?? req.ip ?? 'anonymous'
  }

  private consumeRate(key: string): void {
    const now = Date.now()
    const bucket = this.rates.get(key)
    if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
      this.rates.set(key, { startedAt: now, count: 1 })
      return
    }
    bucket.count++
    if (bucket.count > RATE_LIMIT) {
      throw new HttpException('client log rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS)
    }
  }
}

function normalize(raw: unknown, userId?: string): ClientLogEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entry = raw as ClientLogInput
  const level: ClientLevel =
    entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warn' : 'warn'
  const msg = cleanText(entry.msg, MAX_TEXT)
  const module = cleanToken(entry.module, 120) ?? 'browser'
  if (!msg) return null
  return {
    ts: cleanTimestamp(entry.ts) ?? new Date().toISOString(),
    level,
    module,
    msg: redact(msg) ?? '[redacted]',
    requestId: cleanToken(entry.requestId, 128),
    sessionId: cleanToken(entry.sessionId, 128),
    userId,
    event: cleanToken(entry.event, 120),
    err: redact(cleanText(entry.err, MAX_TEXT)),
    stack: redact(cleanText(entry.stack, MAX_STACK)),
    route: cleanPath(entry.route),
    source: cleanUrl(entry.source),
    resource: cleanUrl(entry.resource),
    line: cleanNumber(entry.line),
    column: cleanNumber(entry.column),
    tag: cleanToken(entry.tag, 32),
  }
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  // Intentional: normalize ASCII control characters received from browser log payloads.
  // eslint-disable-next-line no-control-regex
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return normalized ? normalized.slice(0, max) : undefined
}

function cleanToken(value: unknown, max: number): string | undefined {
  const text = cleanText(value, max)
  return redact(text)
}

function redact(value: string | undefined): string | undefined {
  if (!value) return value
  return value.replace(
    /(?:authorization|token|cookie|password|secret)[\w-]*\s*[:=]\s*[^\s,;]*/gi,
    '[redacted]',
  )
}

function cleanPath(value: unknown): string | undefined {
  const text = cleanText(value, 512)
  return text?.startsWith('/') ? text.split('?')[0] : undefined
}

function cleanUrl(value: unknown): string | undefined {
  const text = cleanText(value, 1_024)
  if (!text) return undefined
  try {
    const url = new URL(text, 'http://client.invalid')
    url.search = ''
    url.hash = ''
    return url.toString().replace('http://client.invalid', '')
  } catch {
    return undefined
  }
}

function cleanTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return undefined
  return value
}

function cleanNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000_000
    ? value
    : undefined
}
