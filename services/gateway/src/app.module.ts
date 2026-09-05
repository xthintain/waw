// gateway 模块装配：JWT 守卫 + auth 代理 + 上传 + 客户端日志。
import { Module } from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { join } from 'node:path'
import { HealthController } from './api/health.controller'
import { AuthProxyController } from './api/auth-proxy.controller'
import { AgentProxyController } from './api/agent-proxy.controller'
import { PresentProxyController } from './api/present-proxy.controller'
import { ClientLogController } from './api/client-log.controller'
import { UploadController } from './api/upload.controller'
import { ProxyService } from './business/proxy.service'
import { JwtVerifier } from './business/jwt-verifier'
import { createObjectStorage } from './business/object-storage'
import { UploadService } from './business/upload.service'
import { AttachmentCache } from './business/upload-cache'
import { JwtAuthGuard } from './shared/jwt-auth.guard'
import { LoggingInterceptor } from './shared/logging.interceptor'
import { ProxyResponseInterceptor } from './shared/proxy-response.interceptor'
import { rootLogger } from './shared/logger'
import { loadConfig, type GatewayConfig } from './config/config'

const UPLOAD_CACHE_FILE =
  process.env.UPLOAD_CACHE_FILE ?? join(process.cwd(), 'data', 'uploads', '.attachment-cache.json')

@Module({
  controllers: [
    HealthController,
    AuthProxyController,
    AgentProxyController,
    PresentProxyController,
    ClientLogController,
    UploadController,
  ],
  providers: [
    { provide: 'GatewayConfig', useFactory: (): GatewayConfig => loadConfig() },
    {
      provide: JwtVerifier,
      useFactory: (cfg: GatewayConfig) => new JwtVerifier(cfg.jwtSecret),
      inject: ['GatewayConfig'],
    },
    ProxyService,
    { provide: AttachmentCache, useFactory: () => new AttachmentCache(UPLOAD_CACHE_FILE) },
    {
      provide: UploadService,
      useFactory: () => {
        const storage = createObjectStorage(
          process.env,
          rootLogger.child({ module: 'object-storage' }),
        )
        const publicApiBase = process.env.PUBLIC_API_BASE ?? '/api'
        const cache = new AttachmentCache(UPLOAD_CACHE_FILE)
        return new UploadService(
          storage,
          rootLogger.child({ module: 'upload' }),
          publicApiBase,
          cache,
        )
      },
    },
    JwtAuthGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ProxyResponseInterceptor },
  ],
})
export class AppModule {}
