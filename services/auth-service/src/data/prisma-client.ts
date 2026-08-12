// 数据层：PrismaClient 单例。仅 data/ 目录依赖 generated/prisma-auth-client，与 agent-service 隔离。
import { PrismaClient } from '../../generated/prisma-auth-client'

let client: PrismaClient | null = null

export function getPrismaClient(): PrismaClient {
  if (!client) {
    client = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    })
  }
  return client
}

/** 仅供测试注入：用给定实例覆盖单例（不污染全局生产路径）。 */
export function setPrismaClientForTesting(instance: PrismaClient | null): void {
  client = instance
}
