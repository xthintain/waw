import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { randomUUID } from 'node:crypto'
import { AppModule } from './app.module'
import { AllExceptionsFilter } from './shared/all-exceptions.filter'
import { PinoLoggerService, rootLogger } from './shared/logger'
import { attachAgentWsProxy } from './shared/proxy-agent-ws'
import { resolveWebDist } from './shared/resolve-web-dist'
import { attachSpaStatic } from './shared/serve-web'

process.env.LOG_SERVICE ??= 'gateway'

async function bootstrap(): Promise<void> {
  const adapter = new FastifyAdapter({
    genReqId: () => randomUUID(),
    logger: false,
    bodyLimit: 55 * 1024 * 1024, // 略大于 50MB 单文件上限，供直传 PUT
  })
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  })
  // 原始二进制 PUT（分块/直传）
  const fastify = app.getHttpAdapter().getInstance()
  // 勿覆盖 Fastify 默认的 application/json（否则 bootstrap 报 already present）
  fastify.addContentTypeParser(
    [
      'application/octet-stream',
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
      'text/plain',
      'text/markdown',
      'text/csv',
    ],
    { parseAs: 'buffer' },
    (_req, body, done) => {
      done(null, body)
    },
  )
  // 通配：其余类型也按 buffer（上传用）
  fastify.addContentTypeParser(/^application\/vnd\./, { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body)
  })
  app.useLogger(new PinoLoggerService())
  app.useGlobalFilters(new AllExceptionsFilter())
  app.enableCors()
  const webDist = resolveWebDist()
  if (webDist) {
    attachSpaStatic(fastify, webDist)
    rootLogger.info({ webDist }, 'gateway serving SPA')
  }
  const port = Number(process.env.PORT ?? 3000)
  await app.listen(port, '0.0.0.0')
  const agentUrl = process.env.AGENT_SERVICE_URL ?? 'http://127.0.0.1:3001'
  attachAgentWsProxy(fastify.server, agentUrl)
  rootLogger.info({ port, agentUrl }, 'gateway started')
}

bootstrap().catch((err: unknown) => {
  rootLogger.error(
    { err: err instanceof Error ? err.message : String(err) },
    'gateway bootstrap failed',
  )
  process.exit(1)
})
