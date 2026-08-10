import { Module } from '@nestjs/common'
import { AgentGateway } from './api/agent.gateway'
import { HealthController } from './api/health.controller'

@Module({
  controllers: [HealthController],
  providers: [AgentGateway],
})
export class AppModule {}
