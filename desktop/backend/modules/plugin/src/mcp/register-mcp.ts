// registerMcpServers：生产装配——按配置逐个用 StdioClientTransport 连接外部 MCP server，
// 把工具注册到 ToolRegistry。单服务连接失败不阻塞其它（记日志后继续）。
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Logger } from 'pino'
import type { ToolRegistry } from '@desktop/shared/tools/tool-registry'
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
