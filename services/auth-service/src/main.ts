import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { randomUUID } from 'node:crypto'
import { AppModule } from './app.module'
import { bootstrapEnv } from './config/config'
import { AllExceptionsFilter } from './shared/all-exceptions.filter'
import { PinoLoggerService, rootLogger } from './shared/logger'

process.env.LOG_SERVICE ??= 'auth'

async function bootstrap(): Promise<void> {
  bootstrapEnv()
  const adapter = new FastifyAdapter({ genReqId: () => randomUUID(), logger: false })
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  })
  app.useLogger(new PinoLoggerService())
  app.useGlobalFilters(new AllExceptionsFilter())
  app.enableCors()
  const port = Number(process.env.PORT ?? 3002)
  await app.listen(port, '0.0.0.0')
  rootLogger.info({ port }, 'auth-service started')
}

bootstrap().catch((err: unknown) => {
  rootLogger.error(
    { err: err instanceof Error ? err.message : String(err) },
    'auth-service bootstrap failed',
  )
  process.exit(1)
})
