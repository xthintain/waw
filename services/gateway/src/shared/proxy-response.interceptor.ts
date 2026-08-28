// Q72 / 入口层透传：把 ProxyService 返回的内部表示 {status, body} 解包——
// 设 HTTP 状态为下游 status、响应体用 body。避免把代理内部包装泄漏给客户端
// （前端按 AuthResult 直接取字段，不解包会导致 token=undefined、登录卡死）。
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common'
import { type FastifyReply, type FastifyRequest } from 'fastify'
import { map, type Observable } from 'rxjs'
import { layerLogger } from './logger'

const log = layerLogger('proxy-response', 'http')

interface ProxyResultShape {
  status: number
  body: unknown
}

function isProxyResult(v: unknown): v is ProxyResultShape {
  return (
    typeof v === 'object' &&
    v !== null &&
    'status' in v &&
    'body' in v &&
    typeof (v as ProxyResultShape).status === 'number' &&
    Object.keys(v).length === 2
  )
}

@Injectable()
export class ProxyResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<FastifyReply>()
    const req = context.switchToHttp().getRequest<FastifyRequest>()
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown'
    const started = Date.now()
    log.debug(
      { requestId, event: 'proxyResponse.intercept.start' },
      'proxy response intercept start',
    )
    return next.handle().pipe(
      map((data) => {
        if (isProxyResult(data)) {
          res.statusCode = data.status
          log.debug(
            {
              requestId,
              status: data.status,
              ms: Date.now() - started,
              event: 'proxyResponse.intercept.done',
            },
            'proxy result unwrapped',
          )
          return data.body
        }
        return data
      }),
    )
  }
}
