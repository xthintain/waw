// APP 级 JWT 守卫：默认所有 HTTP 路由需 access token；@Public() 放行。
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { FastifyRequest } from 'fastify'
import type { AgentConfig } from '@desktop/host/config/config'
import { AuthTokenError, verifyAccessToken } from './access-token'
import { IS_PUBLIC_KEY } from './public.decorator'
import { layerLogger } from './logger'

const log = layerLogger('jwt-auth-guard', 'auth', 'basic')

declare module 'fastify' {
  interface FastifyRequest {
    user?: { sub: string; email: string }
  }
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (isPublic) {
      return true
    }

    const req = context.switchToHttp().getRequest<FastifyRequest>()
    const requestId = String(
      (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown',
    )
    const auth = req.headers.authorization
    if (!auth || !auth.startsWith('Bearer ')) {
      log.warn({ requestId, event: 'auth.guard.reject' }, 'missing bearer token')
      throw new UnauthorizedException('missing bearer token')
    }
    try {
      req.user = verifyAccessToken(auth.slice(7), this.cfg.jwtSecret)
      log.debug(
        { requestId, userId: req.user.sub, event: 'auth.guard.granted' },
        'auth guard granted',
      )
      return true
    } catch (err) {
      log.warn(
        {
          requestId,
          err: err instanceof Error ? err.message : String(err),
          event: 'auth.guard.reject',
        },
        'auth guard rejected',
      )
      throw new UnauthorizedException(err instanceof AuthTokenError ? err.message : 'unauthorized')
    }
  }
}
