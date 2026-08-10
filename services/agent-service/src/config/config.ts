// agent-service 配置加载：从环境变量；生产从 Nacos 拉取。
export interface AgentConfig {
  port: number
  jwtSecret: string
  // LLM 接入（.env 的 LLM_*；未配置则用 StubLLM，保证无密钥也能跑主流程）
  llmProvider: string | undefined
  llmApiKey: string | undefined
  llmBaseUrl: string | undefined
  llmDefaultModel: string
  llmTemperature: number
}

export function loadConfig(): AgentConfig {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is required (see .env.example)')
  }
  return {
    port: Number(process.env.PORT ?? 3001),
    jwtSecret,
    llmProvider: process.env.LLM_PROVIDER,
    llmApiKey: process.env.LLM_API_KEY,
    llmBaseUrl: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
    llmDefaultModel: process.env.LLM_DEFAULT_MODEL ?? 'gpt-4o-mini',
    llmTemperature: Number(process.env.LLM_TEMPERATURE ?? 0.2),
  }
}
