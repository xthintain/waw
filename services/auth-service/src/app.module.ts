// auth-service 模块装配：业务层依赖 UserRepository 接口，由 PrismaUserRepository 实现。
import { Module } from '@nestjs/common'
import { APP_INTERCEPTOR } from '@nestjs/core'
import { AuthController } from './api/auth.controller'
import { HealthController } from './api/health.controller'
import { AuthService } from './business/auth.service'
import { PrismaUserRepository } from './data/prisma-user.repository'
import { type UserRepository } from './data/user.repository'
import { loadConfig } from './config/config'
import { LoggingInterceptor } from './shared/logging.interceptor'

@Module({
  controllers: [HealthController, AuthController],
  providers: [
    { provide: 'UserRepository', useClass: PrismaUserRepository },
    { provide: 'AuthConfig', useFactory: () => loadConfig() },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    {
      provide: AuthService,
      useFactory: (users: UserRepository, cfg: ReturnType<typeof loadConfig>) =>
        new AuthService(users, cfg),
      inject: ['UserRepository', 'AuthConfig'],
    },
  ],
})
export class AppModule {}
