// 认证路由：本地注册/登录/刷新/me + OAuth2 入口（诚实桩）。
// 入口层只做：入参校验、调用业务、返回响应（Q9 不写业务逻辑）。
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common'
import { AuthError, AuthService, type AuthResult } from '../business/auth.service'

interface RegisterDto {
  email: string
  password: string
}

interface LoginDto {
  email: string
  password: string
}

interface RefreshDto {
  refreshToken: string
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('local/register')
  @HttpCode(201)
  async register(@Body() body: RegisterDto): Promise<AuthResult> {
    assertEmailPassword(body)
    try {
      return await this.auth.register(body.email, body.password)
    } catch (err) {
      throw toHttpError(err)
    }
  }

  @Post('local/login')
  @HttpCode(200)
  async localLogin(@Body() body: LoginDto): Promise<AuthResult> {
    assertEmailPassword(body)
    try {
      return await this.auth.localLogin(body.email, body.password)
    } catch (err) {
      throw toHttpError(err)
    }
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body() body: RefreshDto): Promise<AuthResult> {
    try {
      return await this.auth.refresh(body.refreshToken)
    } catch (err) {
      throw toHttpError(err)
    }
  }

  // OAuth2 登录入口：GET /auth/oauth/:provider —— 待接入 passport 重定向（需 .env 配置）
  @Get('oauth/:provider')
  oauthLogin(@Param('provider') provider: string): { message: string; provider: string } {
    try {
      // 仅触发配置校验，真实 code 交换由后续 callback 端点完成
      this.auth.oauthLogin(provider, '')
      return { message: `unexpected: ${provider}`, provider }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { message, provider }
    }
  }

  @Get('me')
  me(@Headers('authorization') authorization?: string): { userId: string; email: string } {
    if (!authorization || !authorization.startsWith('Bearer ')) {
      throw new UnauthorizedException('missing bearer token')
    }
    try {
      const { sub, email } = this.auth.verifyAccess(authorization.slice(7))
      return { userId: sub, email }
    } catch (err) {
      throw toHttpError(err)
    }
  }
}

function assertEmailPassword(body: {
  email: unknown
  password: unknown
}): asserts body is RegisterDto {
  if (typeof body.email !== 'string' || typeof body.password !== 'string') {
    throw new BadRequestException('email and password are required')
  }
}

// AuthError.code → HTTP 状态映射
function toHttpError(err: unknown): Error {
  if (err instanceof AuthError) {
    switch (err.code) {
      case 'USER_EXISTS':
        return new ConflictException(err.message)
      case 'WEAK_PASSWORD':
      case 'INVALID_CREDENTIALS':
        return new BadRequestException(err.message)
      case 'BAD_TOKEN':
        return new UnauthorizedException(err.message)
      case 'OAUTH_UNCONFIGURED':
        return new BadRequestException(err.message)
      default:
        return new UnauthorizedException(err.message)
    }
  }
  return new UnauthorizedException(err instanceof Error ? err.message : 'auth error')
}
