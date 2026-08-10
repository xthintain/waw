// 配置加载：骨架阶段从环境变量读取；生产从 Nacos 拉取（待接入 Nacos Node SDK）
export interface GatewayConfig {
  port: number
  agentServiceUrl: string
  authServiceUrl: string
  jwtSecret: string
}

export function loadConfig(): GatewayConfig {
  const jwtSecret = process.env.JWT_SECRET
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is required (see .env.example)')
  }
  return {
    port: Number(process.env.PORT ?? 3000),
    agentServiceUrl: process.env.AGENT_SERVICE_URL ?? 'http://localhost:3001',
    authServiceUrl: process.env.AUTH_SERVICE_URL ?? 'http://localhost:3002',
    jwtSecret,
  }
}
