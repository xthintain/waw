// gateway 模块装配：APP 级 JWT 守卫 + auth-service 转发。
import { Module } from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { HealthController } from './api/health.controller'
import { AuthProxyController } from './api/auth-proxy.controller'
import { ClientLogController } from './api/client-log.controller'
import { ProxyService } from './business/proxy.service'
import { JwtVerifier } from './business/jwt-verifier'
import { JwtAuthGuard } from './shared/jwt-auth.guard'
import { LoggingInterceptor } from './shared/logging.interceptor'
import { ProxyResponseInterceptor } from './shared/proxy-response.interceptor'
import { loadConfig, type GatewayConfig } from './config/config'

@Module({
  controllers: [HealthController, AuthProxyController, ClientLogController],
  providers: [
    { provide: 'GatewayConfig', useFactory: (): GatewayConfig => loadConfig() },
    {
      provide: JwtVerifier,
      useFactory: (cfg: GatewayConfig) => new JwtVerifier(cfg.jwtSecret),
      inject: ['GatewayConfig'],
    },
    ProxyService,
    JwtAuthGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // 顺序：先日志（记原始），再解包（设状态+返回 body）
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ProxyResponseInterceptor },
  ],
})
export class AppModule {}
