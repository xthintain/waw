// registerMcpServers：生产装配——按配置逐个用 StdioClientTransport 连接外部 MCP server，
// 把工具注册到 ToolRegistry。单服务连接失败不阻塞其它（记日志后继续）。
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Logger } from 'pino'
import type { ToolRegistry } from '../tools/surface/tool-registry'
import { McpConnection, type McpServerConfig } from './mcp-client'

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
