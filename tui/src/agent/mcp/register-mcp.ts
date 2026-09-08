// registerMcpServers：生产装配——按配置逐个用 StdioClientTransport 连接外部 MCP server，
// 把工具注册到 ToolRegistry。单服务连接失败不阻塞其它（记日志后继续）。
// fork 自 services/agent-service/src/business/mcp/register-mcp.ts@8cce5c34，剪裁：
//   pino Logger → TUI layerLogger 推导类型；ToolRegistry → TUI tools/registry.js；import 带 .js 后缀。
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { layerLogger } from '../../logging/index.js'
import type { ToolRegistry } from '../tools/registry.js'
import { McpConnection, type McpServerConfig } from './mcp-client.js'

/** pino Logger（TUI 不直接依赖 pino，从 layerLogger 推导） */
type Logger = ReturnType<typeof layerLogger>

export async function connectMcpServer(
  registry: ToolRegistry,
  cfg: McpServerConfig,
  pluginId: string,
  log: Logger,
): Promise<McpConnection> {
  const conn = new McpConnection(cfg, log)
  await conn.connect(
    new StdioClientTransport({ command: cfg.command, args: cfg.args, env: cfg.env }),
  )
  await conn.registerTo(registry, pluginId, cfg.name)
  return conn
}

export async function registerMcpServers(
  registry: ToolRegistry,
  configs: McpServerConfig[],
  log: Logger,
  pluginIdFor: (cfg: McpServerConfig) => string = (cfg) => `env:${cfg.name}`,
): Promise<McpConnection[]> {
  const conns: McpConnection[] = []
  for (const cfg of configs) {
    try {
      const conn = await connectMcpServer(registry, cfg, pluginIdFor(cfg), log)
      conns.push(conn)
    } catch (err) {
      log.error(
        { server: cfg.name, err: err instanceof Error ? err.message : String(err) },
        'mcp connect failed',
      )
    }
  }
  return conns
}
