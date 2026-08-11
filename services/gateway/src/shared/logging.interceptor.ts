// Q72 入口层日志：记录每个 HTTP 请求的 method/url/status/duration，带 requestId（req.id）。
// 全局拦截器，在 app.module 以 APP_INTERCEPTOR 注册。
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common'
import { type FastifyReply, type FastifyRequest } from 'fastify'
import { Observable, tap } from 'rxjs'
import { rootLogger } from './logger'

const log = rootLogger.child({ module: 'http' })

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<FastifyRequest>()
    const res = context.switchToHttp().getResponse<FastifyReply>()
    const requestId = String(req.id ?? 'unknown')
    const start = Date.now()
    return next.handle().pipe(
      tap({
        next: () => {
          log.info(
            {
              requestId,
              method: req.method,
              url: req.url,
              status: res.statusCode,
              ms: Date.now() - start,
            },
            'request done',
          )
        },
        // 拦截器层的错误已被 AllExceptionsFilter 记录，这里只记响应维度
      }),
    )
  }
}
