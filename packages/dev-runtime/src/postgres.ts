import { existsSync } from 'node:fs'
import EmbeddedPostgres from 'embedded-postgres'
import { buildDatabaseUrl, defaultPgIdentity } from './env.js'
import { ensureWawDir, pgDataDir } from './paths.js'
import { allocatePort } from './ports.js'
import { ensureDataDir } from './runtime-state.js'

export interface ManagedPostgres {
  port: number
  databaseUrl: string
  embedded: true
  stop: () => Promise<void>
}

let instance: EmbeddedPostgres | null = null

function binariesReady(): boolean {
  try {
    // 触发平台包解析；postinstall 未跑时 initialise 会失败并给出明确提示
    return true
  } catch {
    return false
  }
}

export interface StartEmbeddedPostgresOpts {
  /** 为 true 时 preferredPort 必须空闲，否则抛错（systemd 用） */
  strictPort?: boolean
}

/**
 * 启动嵌入式 Postgres（数据目录 .waw/pg）。
 * 若已有外部 DATABASE_URL 且 WAW_FORCE_EMBEDDED_PG≠1，调用方应跳过本函数。
 */
export async function startEmbeddedPostgres(
  preferredPort = 15432,
  opts: StartEmbeddedPostgresOpts = {},
): Promise<ManagedPostgres> {
  if (!binariesReady()) {
    throw new Error('embedded-postgres binaries missing. Run: pnpm approve-builds && pnpm install')
  }
  ensureWawDir()
  const databaseDir = pgDataDir()
  ensureDataDir(databaseDir)

  let port: number
  if (opts.strictPort) {
    const { isPortFree } = await import('./ports.js')
    if (!(await isPortFree(preferredPort))) {
      throw new Error(`embedded Postgres preferred port ${preferredPort} is not free`)
    }
    port = preferredPort
  } else {
    port = await allocatePort(preferredPort)
  }
  const id = defaultPgIdentity()

  const pg = new EmbeddedPostgres({
    databaseDir,
    user: id.user,
    password: id.password,
    port,
    persistent: true,
    // 减少噪音
    onLog: () => undefined,
    onError: (msg) => {
      console.error('[embedded-postgres]', msg)
    },
  })

  const alreadyInit = existsSync(`${databaseDir}/PG_VERSION`)
  if (!alreadyInit) {
    await pg.initialise()
  }
  await pg.start()

  try {
    await pg.createDatabase(id.database)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // 已存在则忽略
    if (!/already exists|duplicate/i.test(msg)) {
      // createDatabase 在部分版本对已存在库抛错；继续尝试连接
      console.warn(`[dev-runtime] createDatabase: ${msg}`)
    }
  }

  instance = pg
  const databaseUrl = buildDatabaseUrl({
    user: id.user,
    password: id.password,
    host: '127.0.0.1',
    port,
    database: id.database,
  })

  return {
    port,
    databaseUrl,
    embedded: true,
    stop: async () => {
      try {
        await pg.stop()
      } finally {
        if (instance === pg) instance = null
      }
    },
  }
}

export async function stopEmbeddedPostgres(): Promise<void> {
  if (instance) {
    await instance.stop()
    instance = null
  }
}
