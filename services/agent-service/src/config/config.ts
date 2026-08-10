// agent-service 配置加载：骨架阶段从环境变量；生产从 Nacos 拉取
export interface AgentConfig {
  port: number
  // LLM 接入点（待 .env 配置后由功能阶段使用，骨架阶段不读取真实值）
  llmProvider: string | undefined
  llmDefaultModel: string | undefined
  llmTemperature: number
}

export function loadConfig(): AgentConfig {
  return {
    port: Number(process.env.PORT ?? 3001),
    llmProvider: process.env.LLM_PROVIDER,
    llmDefaultModel: process.env.LLM_DEFAULT_MODEL,
    llmTemperature: Number(process.env.LLM_TEMPERATURE ?? 0.2),
  }
}
