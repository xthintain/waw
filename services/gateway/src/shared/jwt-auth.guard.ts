// APP 级 JWT 守卫：默认所有路由需 access token；@Public() 路由放行。
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { type FastifyRequest } from 'fastify'
import { IS_PUBLIC_KEY } from './public.decorator'
import { InvalidTokenError, JwtVerifier, type VerifiedUser } from '../business/jwt-verifier'
import { layerLogger } from './logger'

const log = layerLogger('jwt-auth-guard', 'auth')

// 扩展 FastifyRequest 以挂载已验证用户（供下游 controller 读取）。
declare module 'fastify' {
  interface FastifyRequest {
    user?: VerifiedUser
  }
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: JwtVerifier,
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
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown'
    const auth = req.headers.authorization
    if (!auth || !auth.startsWith('Bearer ')) {
      log.warn({ requestId, event: 'auth.guard.reject' }, 'missing bearer token')
      throw new UnauthorizedException('missing bearer token')
    }
    try {
      req.user = this.verifier.verify(auth.slice(7))
      log.debug(
        { requestId, userId: req.user.sub, event: 'auth.guard.granted' },
        'auth guard granted',
      )
      return true
    } catch (err) {
      const reason = err instanceof InvalidTokenError ? err.message : 'invalid token'
      log.warn({ requestId, err: reason, event: 'auth.guard.reject' }, 'auth guard rejected')
      throw new UnauthorizedException(reason)
    }
  }
}
