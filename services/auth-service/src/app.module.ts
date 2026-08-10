// auth-service 模块装配：业务层依赖 UserRepository 接口，由 PrismaUserRepository 实现。
import { Module } from '@nestjs/common'
import { AuthController } from './api/auth.controller'
import { HealthController } from './api/health.controller'
import { AuthService } from './business/auth.service'
import { PrismaUserRepository } from './data/prisma-user.repository'
import { type UserRepository } from './data/user.repository'
import { loadConfig } from './config/config'

@Module({
  controllers: [HealthController, AuthController],
  providers: [
    { provide: 'UserRepository', useClass: PrismaUserRepository },
    { provide: 'AuthConfig', useFactory: () => loadConfig() },
    {
      provide: AuthService,
      useFactory: (users: UserRepository, cfg: ReturnType<typeof loadConfig>) =>
        new AuthService(users, cfg),
      inject: ['UserRepository', 'AuthConfig'],
    },
  ],
})
export class AppModule {}
