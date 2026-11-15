// 认证业务逻辑：本地注册/登录 + JWT + refresh 轮换；OAuth2 为诚实桩（需用户密钥）。
// 依赖 UserRepository 接口（数据层），不直接依赖 Prisma。构造函数可注入，便于单测。
import { Inject, Injectable } from '@nestjs/common'
import type { Logger } from 'pino'
import type { AuthResult } from '@waw/shared-types'
import { type AuthConfig } from '../config/config'
import { rootLogger } from '../shared/logger'
import { type UserRepository } from '../data/user.repository'
import { hashPassword, validatePasswordPolicy, verifyPassword } from './password'
import { hashRefreshToken, verifyRefreshToken } from './token-hash'
import { JwtError, signToken, verifyToken } from './jwt'

// 契约的唯一来源是 `@waw/shared-types`；这里 re-export 保留本服务内的导入路径。
export type { AuthResult }

export class AuthError extends Error {
  constructor(
    public readonly code:
      | 'INVALID_CREDENTIALS'
      | 'USER_EXISTS'
      | 'WEAK_PASSWORD'
      | 'BAD_TOKEN'
      | 'OAUTH_UNCONFIGURED'
      | 'NOT_FOUND',
    message: string,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}

@Injectable()
export class AuthService {
  private readonly logger: Logger = rootLogger.child({ module: 'AuthService' })

  constructor(
    @Inject('UserRepository') private readonly users: UserRepository,
    @Inject('AuthConfig') private readonly cfg: AuthConfig,
  ) {}

  /** 本地注册：创建账号并直接签发会话。 */
  async register(email: string, password: string): Promise<AuthResult> {
    const normalized = normalizeEmail(email)
    const policy = validatePasswordPolicy(password)
    if (!policy.ok) {
      throw new AuthError('WEAK_PASSWORD', policy.reason ?? '密码不合规')
    }
    const existing = await this.users.findByEmail(normalized)
    if (existing) {
      throw new AuthError('USER_EXISTS', '该邮箱已注册')
    }
    const passwordHash = await hashPassword(password)
    const user = await this.users.create({
      email: normalized,
      passwordHash,
      provider: 'local',
      providerId: null,
    })
    this.logger.info({ userId: user.id }, 'user registered')
    return this.issueSession(user.id, user.email)
  }

  /** 本地登录：校验密码后签发会话。 */
  async localLogin(email: string, password: string): Promise<AuthResult> {
    const normalized = normalizeEmail(email)
    const user = await this.users.findByEmail(normalized)
    if (!user || user.passwordHash === null) {
      // 统一错误，避免泄露账号是否存在
      throw new AuthError('INVALID_CREDENTIALS', '邮箱或密码错误')
    }
    const ok = await verifyPassword(password, user.passwordHash)
    if (!ok) {
      throw new AuthError('INVALID_CREDENTIALS', '邮箱或密码错误')
    }
    this.logger.info({ userId: user.id }, 'user logged in')
    return this.issueSession(user.id, user.email)
  }

  /** 刷新：校验 refresh token + 轮换哈希后重签 access/refresh。 */
  async refresh(refreshToken: string): Promise<AuthResult> {
    let payload
    try {
      payload = verifyToken(refreshToken, this.cfg.jwtSecret, 'refresh')
    } catch (err) {
      throw new AuthError(
        'BAD_TOKEN',
        err instanceof JwtError ? err.message : 'invalid refresh token',
      )
    }
    const user = await this.users.findById(payload.sub)
    if (!user || !user.refreshTokenHash) {
      throw new AuthError('BAD_TOKEN', 'refresh session not found')
    }
    const hashOk = verifyRefreshToken(refreshToken, user.refreshTokenHash)
    if (!hashOk) {
      // 哈希不匹配：refresh 已被轮换或撤销
      throw new AuthError('BAD_TOKEN', 'refresh token mismatch')
    }
    return this.issueSession(user.id, user.email)
  }

  /** OAuth2 登录：诚实桩。真实流程需用户在 .env 配置 provider CLIENT_ID/SECRET。 */
  async oauthLogin(provider: string, _code: string): Promise<AuthResult> {
    if (!this.cfg.oauthProviders.includes(provider)) {
      throw new AuthError(
        'OAUTH_UNCONFIGURED',
        `OAuth provider "${provider}" 未配置（在 .env 填写 OAUTH_${provider.toUpperCase()}_CLIENT_ID/SECRET 后接入）`,
      )
    }
    // 配置存在但策略未接入：明确告知下一步
    throw new AuthError(
      'OAUTH_UNCONFIGURED',
      `OAuth ${provider} 策略待接入（passport-oauth2 流程）`,
    )
  }

  /** 校验 access token（供 controller / gateway 复用）。 */
  verifyAccess(token: string): { sub: string; email: string } {
    try {
      const p = verifyToken(token, this.cfg.jwtSecret, 'access')
      return { sub: p.sub, email: p.email }
    } catch (err) {
      throw new AuthError(
        'BAD_TOKEN',
        err instanceof JwtError ? err.message : 'invalid access token',
      )
    }
  }

  private async issueSession(userId: string, email: string): Promise<AuthResult> {
    const accessToken = signToken(
      { sub: userId, email },
      'access',
      this.cfg.jwtSecret,
      this.cfg.jwtAccessTtl,
    )
    const refreshToken = signToken(
      { sub: userId, email },
      'refresh',
      this.cfg.jwtSecret,
      this.cfg.jwtRefreshTtl,
    )
    const refreshTokenHash = hashRefreshToken(refreshToken)
    await this.users.updateRefreshTokenHash(userId, refreshTokenHash)
    return { userId, email, accessToken, refreshToken }
  }
}

function normalizeEmail(email: string): string {
  const trimmed = email.trim().toLowerCase()
  // 仅做基础格式校验，不引入额外依赖
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
    throw new AuthError('INVALID_CREDENTIALS', '邮箱格式不正确')
  }
  return trimmed
}
