import { writeFileSync } from 'node:fs'
import {
  buildDatabaseUrl,
  canReachPostgres,
  defaultPgIdentity,
  ensureRootEnv,
  loadEnvFile,
} from './env.js'
import { preferredPostgresPort } from './ensure-database.js'
import { ensureWawDir, pidFilePath, rootEnvPath } from './paths.js'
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
import { writeRuntimeState } from './runtime-state.js'

export async function runStart(): Promise<void> {
  ensureWawDir()
  ensureRootEnv()
  loadEnvFile(rootEnvPath())

  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is required in .env (run pnpm setup)')
  }

  console.log('[start] building shared packages...')
  await buildSharedTypes()
  await buildPlanCore()
  await buildLlmCompat()

  const forceEmbedded = process.env.WAW_FORCE_EMBEDDED_PG === '1'
  let databaseUrl = process.env.DATABASE_URL?.trim() ?? ''
  let embedded: ManagedPostgres | null = null
  let postgresPort: number | null = null

  const externalOk =
    !forceEmbedded && databaseUrl.length > 0 && (await canReachPostgres(databaseUrl))

  if (externalOk) {
    console.log('[start] using external DATABASE_URL')
  } else {
    if (databaseUrl && !forceEmbedded) {
      console.log('[start] external DATABASE_URL unreachable; falling back to embedded Postgres')
    }
    embedded = await startEmbeddedPostgres(preferredPostgresPort())
    databaseUrl = embedded.databaseUrl
    postgresPort = embedded.port
    console.log(`[start] embedded Postgres :${embedded.port}`)
  }

  console.log('[start] prisma db push...')
  await pushPrismaSchemas(databaseUrl)

  const entryPort = await allocatePort(Number(process.env.WAW_ENTRY_PORT ?? 8787))
  // gateway 内部端口（entry 反代到它）；默认避开 8787
  const gatewayPort = await allocatePort(Number(process.env.WAW_GATEWAY_PORT ?? 18000))
  const authPort = await allocatePort(Number(process.env.WAW_AUTH_PORT ?? 18002))
  const agentPort = await allocatePort(Number(process.env.WAW_AGENT_PORT ?? 18001))
  const webPort = await allocatePort(Number(process.env.WAW_WEB_PORT ?? 18173))

  const children: SpawnedService[] = []
  let proxy: EntryProxy | null = null

  const shutdown = async (code = 0) => {
    console.log('\n[start] shutting down...')
    try {
      if (proxy) await proxy.close()
    } catch {
      /* ignore */
    }
    await stopChildren(children)
    if (embedded) {
      try {
        await embedded.stop()
      } catch (err) {
        console.warn('[start] stop postgres:', err)
      }
    }
    process.exit(code)
  }

  process.on('SIGINT', () => void shutdown(0))
  process.on('SIGTERM', () => void shutdown(0))

  console.log('[start] spawning auth / agent / gateway / web...')
  children.push(
    ...spawnBackendServices({
      databaseUrl,
      gatewayPort,
      authPort,
      agentPort,
      jwtSecret,
    }),
  )
  children.push(spawnWeb(webPort, gatewayPort, agentPort))

  writeFileSync(pidFilePath(), String(process.pid), 'utf8')
  writeRuntimeState({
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
  })

  console.log('[start] waiting for health...')
  await waitForHttp(`http://127.0.0.1:${authPort}/health`, { timeoutMs: 90_000 })
  await waitForHttp(`http://127.0.0.1:${agentPort}/health`, { timeoutMs: 90_000 })
  await waitForHttp(`http://127.0.0.1:${gatewayPort}/health`, { timeoutMs: 90_000 })
  await waitForHttp(`http://127.0.0.1:${webPort}/`, { timeoutMs: 90_000 })

  proxy = startEntryProxy({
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
}
