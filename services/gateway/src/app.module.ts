// gateway 模块装配：JWT 守卫 + auth 代理 + 上传 + 客户端日志。
import { Module } from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { HealthController } from './api/health.controller'
import { AuthProxyController } from './api/auth-proxy.controller'
import { AgentProxyController } from './api/agent-proxy.controller'
import { ClientLogController } from './api/client-log.controller'
import { UploadController } from './api/upload.controller'
import { ProxyService } from './business/proxy.service'
import { JwtVerifier } from './business/jwt-verifier'
import { createObjectStorage } from './business/object-storage'
import { UploadService } from './business/upload.service'
import { JwtAuthGuard } from './shared/jwt-auth.guard'
import { LoggingInterceptor } from './shared/logging.interceptor'
import { ProxyResponseInterceptor } from './shared/proxy-response.interceptor'
import { rootLogger } from './shared/logger'
import { loadConfig, type GatewayConfig } from './config/config'

@Module({
  controllers: [
    HealthController,
    AuthProxyController,
    AgentProxyController,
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
    {
      provide: UploadService,
      useFactory: () => {
        const storage = createObjectStorage(
          process.env,
          rootLogger.child({ module: 'object-storage' }),
        )
        const publicApiBase = process.env.PUBLIC_API_BASE ?? '/api'
        return new UploadService(storage, rootLogger.child({ module: 'upload' }), publicApiBase)
      },
    },
    JwtAuthGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ProxyResponseInterceptor },
  ],
})
export class AppModule {}
