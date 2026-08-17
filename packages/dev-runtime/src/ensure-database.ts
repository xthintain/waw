// 确保 Postgres 可达并完成 prisma db push（嵌入式或外部库）。
import { writeFileSync } from 'node:fs'
import {
  buildDatabaseUrl,
  canReachPostgres,
  defaultPgIdentity,
  ensureRootEnv,
  loadEnvFile,
  upsertRootEnvKeys,
} from './env.js'
import { ensureWawDir, rootEnvPath, wawDir } from './paths.js'
import { isPortFree } from './ports.js'
import { startEmbeddedPostgres, type ManagedPostgres } from './postgres.js'
import { pushPrismaSchemas } from './prisma.js'
import { join } from 'node:path'

export interface EnsureDatabaseResult {
  databaseUrl: string
  embedded: ManagedPostgres | null
  /** 实际监听端口（嵌入式或从 URL 解析） */
  port: number
  mode: 'external' | 'embedded'
}

export function preferredPostgresPort(): number {
  const fromUrl = process.env.DATABASE_URL?.trim()
  if (fromUrl) {
    try {
      const p = Number(new URL(fromUrl).port)
      if (Number.isFinite(p) && p > 0) return p
    } catch {
      /* ignore */
    }
  }
  const fromEnv = Number(process.env.POSTGRES_PORT ?? process.env.WAW_PG_PORT ?? 15432)
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 15432
}

export function resolveConfiguredDatabaseUrl(port = preferredPostgresPort()): string {
  const existing = process.env.DATABASE_URL?.trim()
  if (existing) return existing
  const id = defaultPgIdentity()
  return buildDatabaseUrl({
    ...id,
    host: process.env.POSTGRES_HOST?.trim() || '127.0.0.1',
    port,
  })
}

function writePostgresState(state: {
  mode: 'external' | 'embedded'
  port: number
  databaseUrlMasked: string
  pid: number
  startedAt: string
}): void {
  ensureWawDir()
  writeFileSync(
    join(wawDir(), 'postgres-runtime.json'),
    `${JSON.stringify(state, null, 2)}\n`,
    'utf8',
  )
}

/**
 * 加载 .env → 探测外部库 → 必要时启动嵌入式 PG → 对齐 .env → prisma db push。
 * 返回的 embedded 非空时，调用方负责在进程退出前 stop（daemon 模式）。
 */
export async function ensureDatabase(opts?: {
  /** 跳过 prisma db push（仅起库） */
  skipPush?: boolean
  /** 嵌入式端口占用且无法连通时是否改分配空闲端口（默认 true；systemd 建议 false） */
  allowPortFallback?: boolean
}): Promise<EnsureDatabaseResult> {
  ensureWawDir()
  ensureRootEnv()
  loadEnvFile(rootEnvPath())

  const forceEmbedded = process.env.WAW_FORCE_EMBEDDED_PG === '1'
  const preferred = preferredPostgresPort()
  let databaseUrl = resolveConfiguredDatabaseUrl(preferred)
  const allowPortFallback = opts?.allowPortFallback !== false

  if (!forceEmbedded && (await canReachPostgres(databaseUrl))) {
    console.log('[db] using reachable DATABASE_URL')
    if (!opts?.skipPush) {
      console.log('[db] prisma db push (auth + agent)...')
      await pushPrismaSchemas(databaseUrl)
    }
    const port = Number(new URL(databaseUrl).port || preferred)
    writePostgresState({
      mode: 'external',
      port,
      databaseUrlMasked: databaseUrl.replace(/:[^:@/]+@/, ':***@'),
      pid: process.pid,
      startedAt: new Date().toISOString(),
    })
    return { databaseUrl, embedded: null, port, mode: 'external' }
  }

  if (databaseUrl && !forceEmbedded) {
    console.log('[db] DATABASE_URL unreachable; starting embedded Postgres')
  } else if (forceEmbedded) {
    console.log('[db] WAW_FORCE_EMBEDDED_PG=1; starting embedded Postgres')
  } else {
    console.log('[db] no DATABASE_URL; starting embedded Postgres')
  }

  let port = preferred
  if (!(await isPortFree(port))) {
    // 端口已被占用：若正好是目标 URL 可连通则当外部用；否则尝试换端口或失败
    if (!forceEmbedded && (await canReachPostgres(databaseUrl))) {
      console.log(`[db] port ${port} already serving Postgres; using it`)
      if (!opts?.skipPush) {
        console.log('[db] prisma db push (auth + agent)...')
        await pushPrismaSchemas(databaseUrl)
      }
      writePostgresState({
        mode: 'external',
        port,
        databaseUrlMasked: databaseUrl.replace(/:[^:@/]+@/, ':***@'),
        pid: process.pid,
        startedAt: new Date().toISOString(),
      })
      return { databaseUrl, embedded: null, port, mode: 'external' }
    }
    if (!allowPortFallback) {
      throw new Error(
        `Postgres port ${port} is busy and not reachable as ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}. Free the port or set POSTGRES_PORT / DATABASE_URL.`,
      )
    }
    console.warn(`[db] preferred port ${port} busy; allocating another`)
  }

  const embedded = await startEmbeddedPostgres(port, { strictPort: !allowPortFallback })
  databaseUrl = embedded.databaseUrl
  port = embedded.port

  upsertRootEnvKeys({
    DATABASE_URL: databaseUrl,
    POSTGRES_PORT: String(port),
    POSTGRES_HOST: '127.0.0.1',
  })
  console.log(`[db] embedded Postgres :${port} (DATABASE_URL written to .env)`)

  if (!opts?.skipPush) {
    console.log('[db] prisma db push (auth + agent)...')
    await pushPrismaSchemas(databaseUrl)
  }

  writePostgresState({
    mode: 'embedded',
    port,
    databaseUrlMasked: databaseUrl.replace(/:[^:@/]+@/, ':***@'),
    pid: process.pid,
    startedAt: new Date().toISOString(),
  })

  return { databaseUrl, embedded, port, mode: 'embedded' }
}
