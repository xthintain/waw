import { Module } from '@nestjs/common'
import { AuthController } from './api/auth.controller'
import { HealthController } from './api/health.controller'
import { AuthService } from './business/auth.service'

@Module({
  controllers: [HealthController, AuthController],
  providers: [AuthService],
})
export class AppModule {}
