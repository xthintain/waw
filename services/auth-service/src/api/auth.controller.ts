import { Body, Controller, Get, Param, Post } from '@nestjs/common'
import { AuthService } from '../business/auth.service'

// 认证路由占位。OAuth2 providers 待用户在 .env 配置（Learning contribution）。
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  // OAuth2 登录入口：GET /auth/:provider —— 待接入 passport 重定向到 provider 授权页
  @Get(':provider')
  oauthLogin(@Param('provider') provider: string): { message: string; provider: string } {
    return { message: `oauth login for ${provider} not implemented (skeleton)`, provider }
  }

  // 本地账号登录：POST /auth/local/login { email, password }
  @Post('local/login')
  async localLogin(
    @Body() body: { email: string; password: string },
  ): Promise<{ error: string } | { userId: string; accessToken: string; refreshToken: string }> {
    try {
      return await this.auth.localLogin(body.email, body.password)
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }

  @Get('me')
  me(): { message: string } {
    return { message: 'auth/me not implemented (skeleton)' }
  }
}
