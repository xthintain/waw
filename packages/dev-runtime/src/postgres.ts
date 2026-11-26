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
 * initdb flags 必须按平台区分：
 *
 * - 所有平台都显式 `--encoding=UTF8`，新建集群才不会是 WIN1252/SQL_ASCII。
 * - 只有 Windows 追加 `--locale=C`：initdb 在不传 locale 时取系统 ANSI 代码页
 *   （英文系统为 WIN1252），中文/emoji 写入报 22P05，且已建好的集群不会自愈。
 * - Linux/macOS 不传 `--locale`，保留环境 locale；否则新集群的
 *   datcollate/datctype 会从环境 locale 变成 C，ORDER BY 文本排序、
 *   lower()/upper()（C 只转 ASCII）与 LIKE/ILIKE 语义都会和既有/生产集群不一致。
 */
export function pgInitdbFlags(platform: NodeJS.Platform = process.platform): string[] {
  const flags = ['--encoding=UTF8']
  if (platform === 'win32') flags.push('--locale=C')
  return flags
}

type EmbeddedPostgresOptions = NonNullable<ConstructorParameters<typeof EmbeddedPostgres>[0]>

export function embeddedPostgresOptions(input: {
  databaseDir: string
  user: string
  password: string
  port: number
  onError: (msg: unknown) => void
  /** 仅测试用；默认取运行平台 */
  platform?: NodeJS.Platform
}): EmbeddedPostgresOptions {
  return {
    databaseDir: input.databaseDir,
    user: input.user,
    password: input.password,
    port: input.port,
    persistent: true,
    initdbFlags: pgInitdbFlags(input.platform),
    // 减少噪音
    onLog: () => undefined,
    onError: input.onError,
  }
}

export function isUtf8ServerEncoding(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toUpperCase() === 'UTF8'
}

/**
 * 重建集群的命令行。这条提示主要给 Windows 用户看（WIN1252 集群只在 Windows
 * 出现），而 PowerShell 的 `rm` 只是 Remove-Item 别名、没有 `-rf`，cmd.exe 连
 * `rm` 都没有，所以不能统一打印 POSIX 的 `rm -rf`。
 */
export function recreateClusterCommand(
  databaseDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    return `PowerShell: pnpm stop:local; Remove-Item -Recurse -Force "${databaseDir}"; pnpm setup`
  }
  return `pnpm stop:local; rm -rf "${databaseDir}"; pnpm setup`
}

async function warnIfNotUtf8(
  pg: EmbeddedPostgres,
  database: string,
  databaseDir: string,
): Promise<void> {
  let encoding: string | undefined
  try {
    const client = pg.getPgClient(database, '127.0.0.1')
    await client.connect()
    try {
      const res = await client.query<{ server_encoding: string }>('SHOW server_encoding')
      encoding = res.rows[0]?.server_encoding
    } finally {
      await client.end()
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[dev-runtime] could not read Postgres server_encoding: ${msg}`)
    return
  }
  if (!isUtf8ServerEncoding(encoding)) {
    console.warn(
      `[dev-runtime] embedded Postgres server_encoding is ${encoding ?? 'unknown'}, not UTF8.\n` +
        `[dev-runtime] Chinese/emoji writes will fail with 22P05. Recreate the cluster with:\n` +
        `[dev-runtime]   ${recreateClusterCommand(databaseDir)}`,
    )
  }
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

  const pg = new EmbeddedPostgres(
    embeddedPostgresOptions({
      databaseDir,
      user: id.user,
      password: id.password,
      port,
      onError: (msg) => {
        console.error('[embedded-postgres]', msg)
      },
    }),
  )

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

  // 已存在的集群（alreadyInit）也要查：老的 Windows 集群就是 WIN1252。
  await warnIfNotUtf8(pg, id.database, databaseDir)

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
