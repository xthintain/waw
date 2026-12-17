import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { rootEnvExamplePath, rootEnvPath } from './paths.js'

export const MIN_JWT_SECRET_LENGTH = 32
/** 公开示例 / 模板里出现过的占位值，禁止作为有效签名密钥。 */
export const KNOWN_EXAMPLE_JWT_SECRETS: readonly string[] = [
  'change-me-to-a-long-random-string',
  'change-me',
]

/** 校验 JWT_SECRET：缺失、过短或等于公开示例值都拒绝。返回问题描述或 null。 */
export function validateJwtSecret(secret: string | undefined): string | null {
  const s = secret?.trim() ?? ''
  if (!s) return 'JWT_SECRET is required in .env (run pnpm setup)'
  if (KNOWN_EXAMPLE_JWT_SECRETS.includes(s)) {
    return 'JWT_SECRET must not be the public example value; set a random secret in .env (run pnpm setup)'
  }
  if (s.length < MIN_JWT_SECRET_LENGTH) {
    return `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters; generate one with pnpm setup`
  }
  return null
}

function replaceEnvValue(content: string, key: string, value: string): string {
  const lineRe = new RegExp(`^${key}=.*$`, 'm')
  if (lineRe.test(content)) return content.replace(lineRe, `${key}=${value}`)
  return content.endsWith('\n') ? `${content}${key}=${value}\n` : `${content}\n${key}=${value}\n`
}

/** 由 .env.example 生成首份 .env 内容：把公开 JWT_SECRET 占位值替换为随机密钥。 */
export function bootstrapEnvContent(exampleContent: string, jwtSecret: string): string {
  return replaceEnvValue(exampleContent, 'JWT_SECRET', jwtSecret)
}

/** TCP 探测 DATABASE_URL 对应主机端口是否可连 */
export async function canReachPostgres(databaseUrl: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const u = new URL(databaseUrl)
    const net = await import('node:net')
    const port = Number(u.port || 5432)
    const host = u.hostname || '127.0.0.1'
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host, port }, () => {
        socket.end()
        resolve()
      })
      socket.setTimeout(timeoutMs)
      socket.on('timeout', () => {
        socket.destroy()
        reject(new Error('timeout'))
      })
      socket.on('error', reject)
    })
    return true
  } catch {
    return false
  }
}

/** 更新根 .env 中的键（保留其余行与注释；不存在的键追加到末尾） */
export function upsertRootEnvKeys(updates: Record<string, string>): void {
  const path = rootEnvPath()
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const lines = existing.length ? existing.split('\n') : []
  const seen = new Set<string>()
  const next = lines.map((raw) => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) return raw
    const eq = trimmed.indexOf('=')
    if (eq <= 0) return raw
    const key = trimmed.slice(0, eq).trim()
    if (!(key in updates)) return raw
    seen.add(key)
    return `${key}=${updates[key]}`
  })
  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) next.push(`${key}=${value}`)
  }
  const body = next.join('\n').replace(/\n*$/, '\n')
  writeFileSync(path, body, 'utf8')
  for (const [key, value] of Object.entries(updates)) {
    process.env[key] = value
  }
}

/** 简易 .env 解析（不覆盖已有 process.env） */
export function loadEnvFile(path: string, override = false): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(path)) return out
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
    if (override || process.env[key] === undefined) {
      process.env[key] = value
    }
  }
  return out
}

export function ensureRootEnv(): { created: boolean; path: string } {
  const path = rootEnvPath()
  if (existsSync(path)) return { created: false, path }
  const example = rootEnvExamplePath()
  if (!existsSync(example)) {
    throw new Error(`missing ${example}; cannot bootstrap .env`)
  }
  // 不能原样复制示例里的公开 JWT_SECRET：否则局域网客户端可伪造任意用户 token。
  const jwtSecret = randomBytes(32).toString('hex')
  const content = bootstrapEnvContent(readFileSync(example, 'utf8'), jwtSecret)
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o600 })
  return { created: true, path }
}

export function buildDatabaseUrl(input: {
  user: string
  password: string
  host: string
  port: number
  database: string
}): string {
  const u = encodeURIComponent(input.user)
  const p = encodeURIComponent(input.password)
  return `postgresql://${u}:${p}@${input.host}:${input.port}/${input.database}?schema=public`
}

export function defaultPgIdentity(): {
  user: string
  password: string
  database: string
} {
  return {
    user: process.env.POSTGRES_USER ?? 'agent_workspace',
    password: process.env.POSTGRES_PASSWORD ?? 'change-me',
    database: process.env.POSTGRES_DB ?? 'agent_workspace',
  }
}
