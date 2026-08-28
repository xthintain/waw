// auth-service 转发控制器：把 /api/auth/* 转发到 auth-service。
// 公开路由（登录/注册/刷新/OAuth 入口）标 @Public；/me 受守卫保护（需带 Authorization）。
// 所有转发统一带 x-request-id（入站优先，否则 req.id），保证全链路同一条 requestId。
import { All, Body, Controller, Inject, Param, Post, Req } from '@nestjs/common'
import { type FastifyRequest } from 'fastify'
import { ProxyService } from '../business/proxy.service'
import { type GatewayConfig } from '../config/config'
import { Public } from '../shared/public.decorator'
import { layerLogger } from '../shared/logger'

const log = layerLogger('auth-proxy', 'auth')

@Controller('api/auth')
export class AuthProxyController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject('GatewayConfig') private readonly cfg: GatewayConfig,
  ) {}

  private reqId(req: FastifyRequest): string {
    return (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown'
  }

  private async doForward(
    req: FastifyRequest,
    path: string,
    method: string,
    body: unknown,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ status: number; body: unknown }> {
    const requestId = this.reqId(req)
    const started = Date.now()
    log.info({ requestId, method, path, event: 'auth.proxy.start' }, 'forward to auth-service')
    try {
      const result = await this.proxy.forward(this.cfg.authServiceUrl, path, method, body, headers)
      log.info(
        {
          requestId,
          method,
          path,
          status: result.status,
          ms: Date.now() - started,
          event: 'auth.proxy.done',
        },
        'forward to auth-service done',
      )
      return result
    } catch (err) {
      log.error(
        {
          requestId,
          method,
          path,
          err: err instanceof Error ? err.message : String(err),
          ms: Date.now() - started,
          event: 'auth.proxy.failed',
        },
        'forward to auth-service failed',
      )
      throw err
    }
  }

  @Public()
  @Post('local/register')
  register(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.doForward(req, '/auth/local/register', 'POST', body, {
      'x-request-id': this.reqId(req),
    })
  }

  @Public()
  @Post('local/login')
  login(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.doForward(req, '/auth/local/login', 'POST', body, {
      'x-request-id': this.reqId(req),
    })
  }

  @Public()
  @Post('refresh')
  refresh(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.doForward(req, '/auth/refresh', 'POST', body, {
      'x-request-id': this.reqId(req),
    })
  }

  @Public()
  @All('oauth/:provider')
  oauth(
    @Param('provider') provider: string,
    @Req() req: FastifyRequest,
  ): Promise<{ status: number; body: unknown }> {
    return this.doForward(
      req,
      `/auth/oauth/${encodeURIComponent(provider)}`,
      req.method,
      undefined,
      { 'x-request-id': this.reqId(req) },
    )
  }

  // /me 受守卫保护：转发鉴权头给 auth-service 复核
  @All('me')
  me(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.doForward(req, '/auth/me', req.method, undefined, {
      authorization: req.headers.authorization,
      'x-request-id': this.reqId(req),
    })
  }
}
