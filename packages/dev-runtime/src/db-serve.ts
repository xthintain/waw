import { ensureDatabase } from './ensure-database.js'

/**
 * systemd / 开机守护：确保库可达 + schema，并保持进程存活。
 * - external：idle 等待信号（不占连接）
 * - embedded：持有 EmbeddedPostgres，SIGTERM 时 stop
 */
export async function runDbServe(): Promise<void> {
  const result = await ensureDatabase({ allowPortFallback: false })

  const shutdown = async (code = 0) => {
    console.log('\n[db-serve] shutting down...')
    if (result.embedded) {
      try {
        await result.embedded.stop()
      } catch (err) {
        console.warn('[db-serve] stop postgres:', err)
      }
    }
    process.exit(code)
  }

  process.on('SIGINT', () => void shutdown(0))
  process.on('SIGTERM', () => void shutdown(0))

  console.log(`[db-serve] ready (${result.mode} :${result.port}); holding process for systemd`)
  await new Promise(() => undefined)
}
