// APP 级 JWT 守卫：默认所有路由需 access token；@Public() 路由放行。
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { type FastifyRequest } from 'fastify'
import { IS_PUBLIC_KEY } from './public.decorator'
import { InvalidTokenError, JwtVerifier, type VerifiedUser } from '../business/jwt-verifier'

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
    const auth = req.headers.authorization
    if (!auth || !auth.startsWith('Bearer ')) {
      throw new UnauthorizedException('missing bearer token')
    }
    try {
      req.user = this.verifier.verify(auth.slice(7))
      return true
    } catch (err) {
      throw new UnauthorizedException(
        err instanceof InvalidTokenError ? err.message : 'invalid token',
      )
    }
  }
}
