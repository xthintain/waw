// auth-service 配置加载（单一职责：从环境读取并校验，不含业务）。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { layerLogger } from '../shared/logger'

const log = layerLogger('Config', 'sys', 'basic')

/**
 * auth-service 包根目录。
 * 源码运行时 `__dirname` 是 `src/config`（上两级到包根）；构建后是 `dist/config`（同样上两级）。
 * 两种情形层级一致，故统一用 join(__dirname, '..', '..')。
 */
export const AUTH_SERVICE_ROOT = join(__dirname, '..', '..')

export interface AuthConfig {
  port: number
  jwtSecret: string
  jwtAccessTtl: string
  jwtRefreshTtl: string
  databaseUrl: string
  // OAuth2 providers（Learning contribution：由用户在根 .env 填写对应 CLIENT_ID）
  oauthProviders: string[]
}

/**
 * 启动前补齐 env：Prisma schema 使用 env("DATABASE_URL")，若进程未注入且 cwd 找不到 .env
 * 会直接抛「Environment variable not found: DATABASE_URL」。
 * 顺序：服务 .env → 仓库根 .env → 已有 process.env → POSTGRES_* 拼接。
 */
export function bootstrapEnv(distDir = join(__dirname, '..')): void {
  // dist/ → auth-service/；再上两级到 monorepo 根
  loadEnvFile(join(distDir, '.env'))
  loadEnvFile(join(distDir, '..', '..', '.env'))
  const url = resolveDatabaseUrl()
  process.env.DATABASE_URL = url
  log.debug(
    { event: 'config.bootstrap.done', port: process.env.PORT ?? '3002' },
    'env bootstrap done',
  )
}

export function loadConfig(): AuthConfig {
  const startedAt = Date.now()
  log.info({ event: 'config.load.start' }, 'config load start')
  bootstrapEnv()
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    const err = 'JWT_SECRET is required (see .env.example)'
    log.error({ event: 'config.load.failed', err }, 'config load failed')
    throw new Error(err)
  }
  const oauthProviders = [
    process.env.OAUTH_GITHUB_CLIENT_ID ? 'github' : null,
    process.env.OAUTH_GOOGLE_CLIENT_ID ? 'google' : null,
  ].filter((p): p is string => p !== null)
  const cfg: AuthConfig = {
    port: Number(process.env.PORT ?? 3002),
    jwtSecret,
    jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
    jwtRefreshTtl: process.env.JWT_REFRESH_TTL ?? '7d',
    databaseUrl: resolveDatabaseUrl(),
    oauthProviders,
  }
  log.info(
    {
      event: 'config.load.done',
      port: cfg.port,
      oauthProviders: cfg.oauthProviders,
      ms: Date.now() - startedAt,
    },
    'config load done',
  )
  return cfg
}

/** DATABASE_URL 优先；否则从 POSTGRES_* 拼接（与 .env.example 对齐）。 */
export function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim()
  }
  const user = process.env.POSTGRES_USER ?? 'agent_workspace'
  const pass = process.env.POSTGRES_PASSWORD ?? 'change-me'
  const host = process.env.POSTGRES_HOST ?? 'localhost'
  const port = process.env.POSTGRES_PORT ?? '5432'
  const db = process.env.POSTGRES_DB ?? 'agent_workspace'
  // auth-service 有独立 Prisma schema，落在 auth schema（见 .env.example）；
  // 默认值必须是 auth 而非 public，否则回退拼接时会连到错误的 schema。
  const schema = process.env.POSTGRES_SCHEMA ?? 'auth'
  return `postgresql://${user}:${pass}@${host}:${port}/${db}?schema=${schema}`
}

function loadEnvFile(path: string): void {
  if (!existsSync(path)) return
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (process.env[key] !== undefined) continue
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    process.env[key] = value
  }
}
