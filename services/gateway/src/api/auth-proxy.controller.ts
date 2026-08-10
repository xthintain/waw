// auth-service 转发控制器：把 /api/auth/* 转发到 auth-service。
// 公开路由（登录/注册/刷新/OAuth 入口）标 @Public；/me 受守卫保护（需带 Authorization）。
import { All, Body, Controller, Inject, Param, Post, Req } from '@nestjs/common'
import { type FastifyRequest } from 'fastify'
import { ProxyService } from '../business/proxy.service'
import { type GatewayConfig } from '../config/config'
import { Public } from '../shared/public.decorator'

@Controller('api/auth')
export class AuthProxyController {
  constructor(
    private readonly proxy: ProxyService,
    @Inject('GatewayConfig') private readonly cfg: GatewayConfig,
  ) {}

  @Public()
  @Post('local/register')
  register(@Body() body: unknown): Promise<{ status: number; body: unknown }> {
    return this.proxy.forward(this.cfg.authServiceUrl, '/auth/local/register', 'POST', body, {})
  }

  @Public()
  @Post('local/login')
  login(@Body() body: unknown): Promise<{ status: number; body: unknown }> {
    return this.proxy.forward(this.cfg.authServiceUrl, '/auth/local/login', 'POST', body, {})
  }

  @Public()
  @Post('refresh')
  refresh(@Body() body: unknown): Promise<{ status: number; body: unknown }> {
    return this.proxy.forward(this.cfg.authServiceUrl, '/auth/refresh', 'POST', body, {})
  }

  @Public()
  @All('oauth/:provider')
  oauth(
    @Param('provider') provider: string,
    @Req() req: FastifyRequest,
  ): Promise<{ status: number; body: unknown }> {
    return this.proxy.forward(
      this.cfg.authServiceUrl,
      `/auth/oauth/${encodeURIComponent(provider)}`,
      req.method,
      undefined,
      {},
    )
  }

  // /me 受守卫保护：转发鉴权头给 auth-service 复核
  @All('me')
  me(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.proxy.forward(this.cfg.authServiceUrl, '/auth/me', req.method, undefined, {
      authorization: req.headers.authorization,
    })
  }
}
