// 配置加载：骨架阶段从环境变量读取；生产从 Nacos 拉取（待接入 Nacos Node SDK）
import { createLogger } from '../shared/logger'

const log = createLogger('config')

export interface GatewayConfig {
  port: number
  agentServiceUrl: string
  authServiceUrl: string
  jwtSecret: string
}

export function loadConfig(): GatewayConfig {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    log.error(
      { layer: 'sys', event: 'config.load.failed' },
      'JWT_SECRET is required (see .env.example)',
    )
    throw new Error('JWT_SECRET is required (see .env.example)')
  }
  const cfg: GatewayConfig = {
    port: Number(process.env.PORT ?? 3000),
    agentServiceUrl: process.env.AGENT_SERVICE_URL ?? 'http://localhost:3001',
    authServiceUrl: process.env.AUTH_SERVICE_URL ?? 'http://localhost:3002',
    jwtSecret,
  }
  log.debug({ layer: 'sys', port: cfg.port, event: 'config.load.start' }, 'gateway config loaded')
  return cfg
}
