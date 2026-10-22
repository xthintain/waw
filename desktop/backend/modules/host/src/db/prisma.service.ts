import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { PrismaClient } from '@desktop/host/generated/prisma-agent-client'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'prisma' })

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit(): Promise<void> {
    try {
      await this.$connect()
      log.info('connected')
    } catch (err) {
      log.error({ err }, 'database connect failed')
      throw err
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect()
  }
}
