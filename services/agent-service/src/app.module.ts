// agent-service 模块装配：LlmProvider 工厂 + AgentRunner + 会话存储 + WS gateway。
import { Module } from '@nestjs/common'
import { AgentGateway } from './api/agent.gateway'
import { HealthController } from './api/health.controller'
import { AgentRunner } from './agents/agent-runner'
import { createLlmProvider, type LlmConfig } from './business/llm-provider'
import { InMemorySessionStore } from './business/session-store'
import { loadConfig, type AgentConfig } from './config/config'

@Module({
  controllers: [HealthController],
  providers: [
    { provide: 'AgentConfig', useFactory: (): AgentConfig => loadConfig() },
    {
      provide: 'LlmProvider',
      useFactory: (cfg: AgentConfig) => createLlmProvider(toLlmConfig(cfg)),
      inject: ['AgentConfig'],
    },
    AgentRunner,
    { provide: 'SessionStore', useClass: InMemorySessionStore },
    AgentGateway,
  ],
})
export class AppModule {}

function toLlmConfig(cfg: AgentConfig): LlmConfig {
  return {
    provider: cfg.llmProvider,
    apiKey: cfg.llmApiKey,
    baseUrl: cfg.llmBaseUrl,
    model: cfg.llmDefaultModel,
    temperature: cfg.llmTemperature,
  }
}
