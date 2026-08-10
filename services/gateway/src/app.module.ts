// gateway 模块装配：APP 级 JWT 守卫 + auth-service 转发。
import { Module } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'
import { HealthController } from './api/health.controller'
import { AuthProxyController } from './api/auth-proxy.controller'
import { ProxyService } from './business/proxy.service'
import { JwtVerifier } from './business/jwt-verifier'
import { JwtAuthGuard } from './shared/jwt-auth.guard'
import { loadConfig, type GatewayConfig } from './config/config'

@Module({
  controllers: [HealthController, AuthProxyController],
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
  ],
})
export class AppModule {}
