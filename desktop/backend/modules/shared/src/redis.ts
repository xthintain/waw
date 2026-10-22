// Redis 客户端：会话 memory L2 热缓存。连不上则返回 null，调用方降级 L1+PG。
import Redis from 'ioredis'
import type { AgentConfig } from '@desktop/host/config/config'
import { rootLogger } from './logger'

const log = rootLogger.child({ module: 'redis' })

export type MemoryRedis = Redis

export function createMemoryRedis(cfg: AgentConfig): MemoryRedis | null {
  if (!cfg.redisEnabled) {
    log.info('redis disabled by config')
    return null
  }
  try {
    const client = new Redis({
      host: cfg.redisHost,
      port: cfg.redisPort,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 1000)),
    })
    client.on('error', (err) => {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'redis error')
    })
    client.on('connect', () => {
      log.info({ host: cfg.redisHost, port: cfg.redisPort }, 'redis connected')
    })
    return client
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'redis init failed; memory L2 degraded',
    )
    return null
  }
}

export function memoryRedisKey(userId: string, sessionId: string): string {
  return `waw:mem:${userId}:${sessionId}`
}
