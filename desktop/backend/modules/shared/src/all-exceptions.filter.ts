import {
  type ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common'
import { type FastifyReply, type FastifyRequest } from 'fastify'
import { requestLogger } from './logger'

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp()
    const req = ctx.getRequest<FastifyRequest>()
    const res = ctx.getResponse<FastifyReply>()
    const requestId = String(req.id ?? 'unknown')

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR
    const payload =
      exception instanceof HttpException ? exception.getResponse() : 'internal server error'

    requestLogger(requestId).error(
      {
        err: exception instanceof Error ? exception.message : String(exception),
        status,
        path: req.url,
      },
      'unhandled exception',
    )

    res.code(status).send({
      statusCode: status,
      message: typeof payload === 'string' ? payload : (payload as Record<string, unknown>),
      requestId,
    })
  }
}
