// auth-service 配置加载
export interface AuthConfig {
  port: number
  jwtSecret: string
  jwtAccessTtl: string
  jwtRefreshTtl: string
  databaseUrl: string | undefined
  // OAuth2 providers（Learning contribution：由用户在根 .env 填写对应 CLIENT_ID）
  oauthProviders: string[]
}

export function loadConfig(): AuthConfig {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is required (see .env.example)')
  }
  const oauthProviders = [
    process.env.OAUTH_GITHUB_CLIENT_ID ? 'github' : null,
    process.env.OAUTH_GOOGLE_CLIENT_ID ? 'google' : null,
  ].filter((p): p is string => p !== null)
  return {
    port: Number(process.env.PORT ?? 3002),
    jwtSecret,
    jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
    jwtRefreshTtl: process.env.JWT_REFRESH_TTL ?? '7d',
    databaseUrl: process.env.DATABASE_URL,
    oauthProviders,
  }
}
