// 认证业务逻辑占位（OAuth2 + 本地账号 + JWT）
// 骨架阶段：方法签名与 TODO 就位，不接真实 provider/DB（待 .env 配置 + Prisma migrate 后接入）。
// 决策：OAuth2 为主（passport-oauth2）+ 本地账号兜底（bcrypt + 标准 8 位密码），JWT 会话。
export interface AuthResult {
  userId: string
  accessToken: string
  refreshToken: string
}

export class AuthService {
  /**
   * OAuth2 登录。
   * TODO(2026-08-10): passport-oauth2 流程，providers 见根 .env（用户填写 CLIENT_ID/SECRET）。
   */
  async oauthLogin(_provider: string, _code: string): Promise<AuthResult> {
    throw new Error('oauthLogin not implemented (skeleton)')
  }

  /**
   * 本地账号登录。
   * TODO(2026-08-10): bcrypt 校验 + JWT 签发；密码策略 = 标准 8 位 + 基础复杂度（用户设定）。
   */
  async localLogin(_email: string, _password: string): Promise<AuthResult> {
    throw new Error('localLogin not implemented (skeleton)')
  }

  /** JWT 刷新。TODO(2026-08-10): 校验 refresh token 后重签 access/refresh。 */
  async refresh(_refreshToken: string): Promise<AuthResult> {
    throw new Error('refresh not implemented (skeleton)')
  }
}
