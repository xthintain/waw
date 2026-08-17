import { ensureDatabase } from './ensure-database.js'

/** 一次性：确保库可达 + schema（嵌入式若需则启动后立刻停掉，数据保留） */
export async function runDbInit(): Promise<void> {
  const result = await ensureDatabase({ allowPortFallback: true })
  if (result.embedded) {
    await result.embedded.stop()
    console.log('[db-init] embedded Postgres stopped (data kept under .waw/pg)')
  }
  console.log(`[db-init] done (${result.mode} :${result.port})`)
}
