// 统一 HTTP 入口日志拦截器（三服务共用，来自 @waw/logger 的上层封装）。
// 记录每个 HTTP 请求的 method/url/status/duration，带 requestId（优先取入站 x-request-id，否则 req.id）。
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common'
import { type FastifyReply, type FastifyRequest } from 'fastify'
import { Observable, tap } from 'rxjs'
// 从核心模块直接取（不经包入口），避免 index ↔ interceptor 的循环依赖。
import { createLogger, isLayerEnabled, detailFor } from './logger-core.js'

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly log = createLogger('http', { service: process.env.LOG_SERVICE })

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<FastifyRequest>()
    const res = context.switchToHttp().getResponse<FastifyReply>()
    const requestId = String(
      (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown',
    )
    const start = Date.now()
    return next.handle().pipe(
      tap({
        next: () => {
          if (!isLayerEnabled('http')) return
          const detail = detailFor('http')
          const base = {
            requestId,
            layer: 'http',
            detail,
            method: req.method,
            url: req.url,
            status: res.statusCode,
            ms: Date.now() - start,
          }
          // detail=basic 只记完成；summary/debug 记更多
          if (detail === 'basic') {
            this.log.info(base, 'request done')
          } else {
            this.log.info(
              {
                ...base,
                ...(detail === 'debug' || detail === 'trace'
                  ? { ip: req.ip, ua: req.headers['user-agent'] }
                  : {}),
              },
              'request done',
            )
          }
        },
      }),
    )
  }
}
