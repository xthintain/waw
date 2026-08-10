// auth-service 配置加载（单一职责：从环境读取并校验，不含业务）。
export interface AuthConfig {
  port: number
  jwtSecret: string
  jwtAccessTtl: string
  jwtRefreshTtl: string
  databaseUrl: string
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
    databaseUrl: resolveDatabaseUrl(),
    oauthProviders,
  }
}

// DATABASE_URL 优先；否则从 POSTGRES_* 拼接（与 .env.example 对齐）。
function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL
  }
  const user = process.env.POSTGRES_USER ?? 'agent_workspace'
  const pass = process.env.POSTGRES_PASSWORD ?? 'change-me'
  const host = process.env.POSTGRES_HOST ?? 'localhost'
  const port = process.env.POSTGRES_PORT ?? '5432'
  const db = process.env.POSTGRES_DB ?? 'agent_workspace'
  return `postgresql://${user}:${pass}@${host}:${port}/${db}?schema=public`
}
