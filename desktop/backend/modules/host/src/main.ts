import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { WsAdapter } from '@nestjs/platform-ws'
import { randomUUID } from 'node:crypto'
import { AppModule } from './app.module'
import { AllExceptionsFilter } from '@desktop/shared/all-exceptions.filter'
import { PinoLoggerService, rootLogger } from '@desktop/shared/logger'

process.env.LOG_SERVICE ??= 'agent'

async function bootstrap(): Promise<void> {
  const adapter = new FastifyAdapter({ genReqId: () => randomUUID(), logger: false })
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  })
  app.useLogger(new PinoLoggerService())
  app.useGlobalFilters(new AllExceptionsFilter())
  app.useWebSocketAdapter(new WsAdapter(app)) // 注册 WS 适配器：AgentGateway 才能绑定 /agent
  app.enableCors()
  const port = Number(process.env.PORT ?? 3001)
  await app.listen(port, '0.0.0.0')
  rootLogger.info({ port }, 'agent-service started')
}

bootstrap().catch((err: unknown) => {
  rootLogger.error(
    { err: err instanceof Error ? err.message : String(err) },
    'agent-service bootstrap failed',
  )
  process.exit(1)
})
