import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { randomUUID } from 'node:crypto'
import { AppModule } from './app.module'
import { AllExceptionsFilter } from './shared/all-exceptions.filter'
import { PinoLoggerService, rootLogger } from './shared/logger'

async function bootstrap(): Promise<void> {
  const adapter = new FastifyAdapter({
    genReqId: () => randomUUID(), // 每请求生成 request id（Q72 全链路追踪）
    logger: false, // 用 pino 统一管，关 fastify 内置 logger
  })
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  })
  app.useLogger(new PinoLoggerService())
  app.useGlobalFilters(new AllExceptionsFilter())
  app.enableCors()
  const port = Number(process.env.PORT ?? 3000)
  await app.listen(port, '0.0.0.0')
  rootLogger.info({ port }, 'gateway started')
}

bootstrap().catch((err: unknown) => {
  rootLogger.error(
    { err: err instanceof Error ? err.message : String(err) },
    'gateway bootstrap failed',
  )
  process.exit(1)
})
