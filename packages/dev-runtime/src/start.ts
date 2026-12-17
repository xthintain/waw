import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import {
  buildDatabaseUrl,
  canReachPostgres,
  defaultPgIdentity,
  ensureRootEnv,
  loadEnvFile,
  validateJwtSecret,
} from './env.js'
import { preferredPostgresPort } from './ensure-database.js'
import { ensureWawDir, pidFilePath, rootEnvPath, runtimeStatePath } from './paths.js'
import { allocatePort, waitForHttp } from './ports.js'
import { startEmbeddedPostgres, type ManagedPostgres } from './postgres.js'
import { pushPrismaSchemas } from './prisma.js'
import {
  buildLlmCompat,
  buildPlanCore,
  buildSharedTypes,
  spawnBackendServices,
  spawnWeb,
  stopChildren,
  type SpawnedService,
} from './processes.js'
import { startEntryProxy, type EntryProxy } from './proxy.js'
import { clearRuntimeState, writeRuntimeState, type RuntimeState } from './runtime-state.js'

/** runStart 的可注入依赖面：生产用默认实现，单测替换副作用边界。 */
export interface StartDeps {
  ensureWawDir: typeof ensureWawDir
  ensureRootEnv: typeof ensureRootEnv
  loadEnvFile: typeof loadEnvFile
  rootEnvPath: typeof rootEnvPath
  pidFilePath: () => string
  runtimeStatePath: () => string
  buildSharedTypes: typeof buildSharedTypes
  buildPlanCore: typeof buildPlanCore
  buildLlmCompat: typeof buildLlmCompat
  canReachPostgres: typeof canReachPostgres
  startEmbeddedPostgres: typeof startEmbeddedPostgres
  pushPrismaSchemas: typeof pushPrismaSchemas
  preferredPostgresPort: typeof preferredPostgresPort
  allocatePort: typeof allocatePort
  waitForHttp: typeof waitForHttp
  spawnBackendServices: typeof spawnBackendServices
  spawnWeb: typeof spawnWeb
  stopChildren: typeof stopChildren
  startEntryProxy: typeof startEntryProxy
  /** 默认注册 SIGINT/SIGTERM；单测传 noop 避免污染进程监听。 */
  registerSignals?: (handler: () => void) => void
}

const defaultDeps: StartDeps = {
  ensureWawDir,
  ensureRootEnv,
  loadEnvFile,
  rootEnvPath,
  pidFilePath,
  runtimeStatePath,
  buildSharedTypes,
  buildPlanCore,
  buildLlmCompat,
  canReachPostgres,
  startEmbeddedPostgres,
  pushPrismaSchemas,
  preferredPostgresPort,
  allocatePort,
  waitForHttp,
  spawnBackendServices,
  spawnWeb,
  stopChildren,
  startEntryProxy,
}

function removeFileIfExists(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path)
  } catch {
    /* ignore */
  }
}

export async function runStart(overrides: Partial<StartDeps> = {}): Promise<void> {
  const deps: StartDeps = { ...defaultDeps, ...overrides }
  deps.ensureWawDir()
  deps.ensureRootEnv()
  deps.loadEnvFile(deps.rootEnvPath())

  const jwtProblem = validateJwtSecret(process.env.JWT_SECRET)
  if (jwtProblem) {
    throw new Error(jwtProblem)
  }
  const jwtSecret = (process.env.JWT_SECRET ?? '').trim()

  console.log('[start] building shared packages...')
  await deps.buildSharedTypes()
  await deps.buildPlanCore()
  await deps.buildLlmCompat()

  const children: SpawnedService[] = []
  let proxy: EntryProxy | null = null
  let embedded: ManagedPostgres | null = null
  let postgresPort: number | null = null
  let cleanupPromise: Promise<void> | undefined
  let shuttingDown = false

  /** 失败与正常退出共用同一套清理：反代、子进程（含 POSIX 进程组）、嵌入式 PG、runtime/pid。 */
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      try {
        if (proxy) await proxy.close()
      } catch {
        /* ignore */
      }
      try {
        await deps.stopChildren(children)
      } catch (err) {
        console.warn('[start] stop children:', err)
      }
      if (embedded) {
        try {
          await embedded.stop()
        } catch (err) {
          console.warn('[start] stop postgres:', err)
        }
      }
      clearRuntimeState(deps.runtimeStatePath())
      removeFileIfExists(deps.pidFilePath())
    })()
    return cleanupPromise
  }

  const shutdown = async (code = 0): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    console.log('\n[start] shutting down...')
    await cleanup()
    process.exit(code)
  }

  const registerSignals =
    deps.registerSignals ??
    ((handler: () => void) => {
      process.on('SIGINT', handler)
      process.on('SIGTERM', handler)
    })
  registerSignals(() => void shutdown(0))

  try {
    const forceEmbedded = process.env.WAW_FORCE_EMBEDDED_PG === '1'
    let databaseUrl = process.env.DATABASE_URL?.trim() ?? ''

    const externalOk =
      !forceEmbedded && databaseUrl.length > 0 && (await deps.canReachPostgres(databaseUrl))

    if (externalOk) {
      console.log('[start] using external DATABASE_URL')
    } else {
      if (databaseUrl && !forceEmbedded) {
        console.log('[start] external DATABASE_URL unreachable; falling back to embedded Postgres')
      }
      embedded = await deps.startEmbeddedPostgres(deps.preferredPostgresPort())
      databaseUrl = embedded.databaseUrl
      postgresPort = embedded.port
      console.log(`[start] embedded Postgres :${embedded.port}`)
    }

    console.log('[start] prisma db push...')
    await deps.pushPrismaSchemas(databaseUrl)

    const entryPort = await deps.allocatePort(Number(process.env.WAW_ENTRY_PORT ?? 8787))
    // gateway 内部端口（entry 反代到它）；默认避开 8787
    const gatewayPort = await deps.allocatePort(Number(process.env.WAW_GATEWAY_PORT ?? 18000))
    const authPort = await deps.allocatePort(Number(process.env.WAW_AUTH_PORT ?? 18002))
    const agentPort = await deps.allocatePort(Number(process.env.WAW_AGENT_PORT ?? 18001))
    const webPort = await deps.allocatePort(Number(process.env.WAW_WEB_PORT ?? 18173))

    console.log('[start] spawning auth / agent / gateway / web...')
    children.push(
      ...deps.spawnBackendServices({
        databaseUrl,
        gatewayPort,
        authPort,
        agentPort,
        jwtSecret,
      }),
    )
    children.push(deps.spawnWeb(webPort, gatewayPort, agentPort))

    writeFileSync(deps.pidFilePath(), String(process.pid), 'utf8')
    const runtimeState: RuntimeState = {
      entryPort,
      gatewayPort,
      authPort,
      agentPort,
      webPort,
      postgresPort,
      databaseUrl: databaseUrl.replace(/:[^:@/]+@/, ':***@'),
      embeddedPostgres: Boolean(embedded),
      startedAt: new Date().toISOString(),
      pids: {
        auth: children.find((c) => c.name === 'auth')?.pid,
        agent: children.find((c) => c.name === 'agent')?.pid,
        gateway: children.find((c) => c.name === 'gateway')?.pid,
        web: children.find((c) => c.name === 'web')?.pid,
      },
    }
    writeRuntimeState(runtimeState, deps.runtimeStatePath())

    console.log('[start] waiting for health...')
    await deps.waitForHttp(`http://127.0.0.1:${authPort}/health`, { timeoutMs: 90_000 })
    await deps.waitForHttp(`http://127.0.0.1:${agentPort}/health`, { timeoutMs: 90_000 })
    await deps.waitForHttp(`http://127.0.0.1:${gatewayPort}/health`, { timeoutMs: 90_000 })
    await deps.waitForHttp(`http://127.0.0.1:${webPort}/`, { timeoutMs: 90_000 })

    proxy = deps.startEntryProxy({
      entryPort,
      gatewayPort,
      agentPort,
      webPort,
      onError: (err) => {
        console.error(`[start] entry proxy on :${entryPort} failed: ${err.message}`)
        void shutdown(1)
      },
    })

    const id = defaultPgIdentity()
    const shownUrl =
      embedded?.databaseUrl ??
      buildDatabaseUrl({
        ...id,
        host: '127.0.0.1',
        port: postgresPort ?? Number(process.env.POSTGRES_PORT ?? 5432),
      })

    console.log('')
    console.log('────────────────────────────────────────')
    console.log(`  Local runtime ready`)
    console.log(`  Open:     http://127.0.0.1:${entryPort}/`)
    console.log(`  Gateway:  http://127.0.0.1:${gatewayPort}/health (internal)`)
    console.log(`  Postgres: ${embedded ? `embedded :${postgresPort}` : 'external'}`)
    console.log(`  Logs:     .waw/logs/`)
    console.log(`  DB URL:   ${shownUrl.replace(/:[^:@/]+@/, ':***@')}`)
    console.log('  Stop:     Ctrl+C  or  pnpm stop:local')
    console.log('────────────────────────────────────────')
    console.log('')

    // 保持进程
    await new Promise(() => undefined)
  } catch (err) {
    console.error('[start] startup failed:', err instanceof Error ? err.message : err)
    await cleanup()
    throw err
  }
}
