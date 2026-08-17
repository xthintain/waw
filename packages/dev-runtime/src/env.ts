import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { rootEnvExamplePath, rootEnvPath } from './paths.js'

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
  writeFileSync(path, readFileSync(example, 'utf8'), 'utf8')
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
