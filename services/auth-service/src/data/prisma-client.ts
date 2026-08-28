// 数据层：PrismaClient 单例。仅 data/ 目录依赖 generated/prisma-auth-client，与 agent-service 隔离。
import { PrismaClient } from '../../generated/prisma-auth-client'
import { bootstrapEnv, resolveDatabaseUrl } from '../config/config'
import { layerLogger } from '../shared/logger'

const log = layerLogger('PrismaClient', 'db', 'basic')

let client: PrismaClient | null = null

export function getPrismaClient(): PrismaClient {
  if (!client) {
    const startedAt = Date.now()
    // 显式传入 url，避免仅依赖 Prisma 自动读 .env（cwd/部署方式不同时会丢 DATABASE_URL）
    bootstrapEnv()
    const url = resolveDatabaseUrl()
    process.env.DATABASE_URL = url
    log.info({ event: 'prisma.client.init.start' }, 'prisma client init start')
    try {
      client = new PrismaClient({
        datasources: { db: { url } },
        log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
      })
      log.info({ event: 'prisma.client.init.done', ms: Date.now() - startedAt }, 'prisma client init done')
    } catch (err) {
      log.error({ event: 'prisma.client.init.failed', err: err instanceof Error ? err.message : String(err) }, 'prisma client init failed')
      throw err
    }
  }
  return client
}

/** 仅供测试注入：用给定实例覆盖单例（不污染全局生产路径）。 */
export function setPrismaClientForTesting(instance: PrismaClient | null): void {
  client = instance
}
