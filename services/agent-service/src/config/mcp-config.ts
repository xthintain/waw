/**
 * One external MCP server entry as it appears in configuration (`MCP_SERVERS`).
 *
 * Lives in `config/` because the parser owns it; `business/mcp/mcp-client.ts`
 * re-exports it so existing importers keep working without a config → business
 * dependency.
 */
export interface McpServerConfig {
  /** 配置中心/日志里标识此 MCP server 的名字（唯一） */
  name: string
  command: string
  args?: string[]
  env?: Record<string, string>
}
