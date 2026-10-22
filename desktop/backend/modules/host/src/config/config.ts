// agent-service 配置加载：从环境变量；生产从 Nacos 拉取。
import type { McpServerConfig } from '@desktop/plugin/mcp/mcp-client'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('config', 'sys', 'basic')

export interface AgentConfig {
  port: number
  jwtSecret: string
  // LLM 接入（.env 的 LLM_*；未配置则用 StubLLM，保证无密钥也能跑主流程）
  llmProvider: string | undefined
  llmApiKey: string | undefined
  llmBaseUrl: string | undefined
  llmDefaultModel: string
  llmTemperature: number
  // 外部 MCP server 列表（.env 的 MCP_SERVERS，JSON 数组；P2 外部工具连接）
  mcpServers: McpServerConfig[]
  /** 会话 memory L2；REDIS_ENABLED=0 可关 */
  redisEnabled: boolean
  redisHost: string
  redisPort: number
}

export function loadConfig(): AgentConfig {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is required (see .env.example)')
  }
  const config = {
    port: Number(process.env.PORT ?? 3001),
    jwtSecret,
    llmProvider: process.env.LLM_PROVIDER,
    llmApiKey: process.env.LLM_API_KEY,
    llmBaseUrl: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
    llmDefaultModel: process.env.LLM_DEFAULT_MODEL ?? 'gpt-4o-mini',
    llmTemperature: Number(process.env.LLM_TEMPERATURE ?? 0.2),
    mcpServers: parseMcpServers(process.env.MCP_SERVERS),
    redisEnabled: process.env.REDIS_ENABLED !== '0' && process.env.REDIS_ENABLED !== 'false',
    redisHost: process.env.REDIS_HOST ?? 'localhost',
    redisPort: Number(process.env.REDIS_PORT ?? 6379),
  }
  log.debug(
    {
      port: config.port,
      mcpServers: config.mcpServers.length,
      redisEnabled: config.redisEnabled,
      event: 'config.loaded',
    },
    'agent config loaded',
  )
  return config
}

function parseMcpServers(raw: string | undefined): McpServerConfig[] {
  if (!raw) {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(
      (c): c is McpServerConfig =>
        typeof c === 'object' &&
        c !== null &&
        typeof (c as McpServerConfig).name === 'string' &&
        typeof (c as McpServerConfig).command === 'string',
    )
  } catch {
    return []
  }
}
