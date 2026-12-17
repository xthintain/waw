import { ensureRootEnv, loadEnvFile, validateJwtSecret } from './env.js'
import { preferredPostgresPort } from './ensure-database.js'
import { ensureWawDir, rootEnvPath } from './paths.js'
import { startEmbeddedPostgres } from './postgres.js'
import { pushPrismaSchemas } from './prisma.js'
import { buildLlmCompat, buildPlanCore, buildSharedTypes } from './processes.js'

export async function runSetup(): Promise<void> {
  ensureWawDir()
  const envResult = ensureRootEnv()
  loadEnvFile(rootEnvPath())
  console.log(
    envResult.created
      ? `[setup] created ${envResult.path} from .env.example`
      : `[setup] using existing ${envResult.path}`,
  )

  const jwtProblem = validateJwtSecret(process.env.JWT_SECRET)
  if (jwtProblem) {
    throw new Error(`[setup] ${jwtProblem}`)
  }

  console.log('[setup] building shared packages...')
  await buildSharedTypes()
  await buildPlanCore()
  await buildLlmCompat()

  const forceEmbedded = process.env.WAW_FORCE_EMBEDDED_PG === '1'
  const externalUrl = process.env.DATABASE_URL?.trim()
  let databaseUrl = externalUrl

  if (!databaseUrl || forceEmbedded) {
    console.log('[setup] starting embedded Postgres to run migrations...')
    const pg = await startEmbeddedPostgres(preferredPostgresPort())
    databaseUrl = pg.databaseUrl
    console.log(`[setup] embedded Postgres on port ${pg.port}`)
    console.log('[setup] prisma db push (auth + agent)...')
    await pushPrismaSchemas(databaseUrl)
    await pg.stop()
    console.log('[setup] embedded Postgres stopped (data kept under .waw/pg)')
  } else {
    console.log('[setup] using existing DATABASE_URL for prisma db push...')
    await pushPrismaSchemas(databaseUrl)
  }

  console.log('[setup] done. Next: pnpm start:local  or  pnpm db:init / deploy:domain')
}
