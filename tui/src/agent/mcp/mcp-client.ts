// McpConnection：一个外部 MCP server 的连接。单一职责：连接→列工具→注册到 ToolRegistry，
// handler 通过 client.callTool 转发执行。harness 统一管理内置 + 外部 MCP 工具（Q9 分层）。
// 连接 transport 由调用方注入，便于生产用 StdioClientTransport、测试用 InMemoryTransport。
// fork 自 services/agent-service/src/business/mcp/mcp-client.ts@8cce5c34，三处剪裁：
//   1) pino Logger → TUI layerLogger 推导类型（TUI 不直接依赖 pino）
//   2) stripActionDescription → TUI tools/action-description.js（同签名）
//   3) ToolHandler/ToolRegistry → TUI tools/registry.js（导出名相同）
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import { layerLogger } from '../../logging/index.js'
import { stripActionDescription } from '../tools/action-description.js'
import type { ToolHandler, ToolRegistry } from '../tools/registry.js'

/** pino Logger（TUI 不直接依赖 pino，从 layerLogger 推导） */
type Logger = ReturnType<typeof layerLogger>

export interface McpServerConfig {
  /** 配置中心/日志里标识此 MCP server 的名字（唯一） */
  name: string
  command: string
  args?: string[]
  env?: Record<string, string>
}

export function mcpRequestTimeoutMs(): number {
  const raw = process.env.MCP_CONNECT_TIMEOUT_MS
  const n = raw ? Number(raw) : 120_000
  return Number.isFinite(n) && n > 0 ? n : 120_000
}

/** 一个外部 MCP server 的连接：连→列工具→注册到 registry，handler 走 callTool。 */
export class McpConnection {
  private readonly client: Client
  private connected = false
  private readonly timeoutMs: number

  constructor(
    private readonly cfg: McpServerConfig,
    private readonly log: Logger,
  ) {
    this.client = new Client({ name: 'webui-agent', version: '1.0.0' })
    this.timeoutMs = mcpRequestTimeoutMs()
  }

  async connect(transport: Transport): Promise<void> {
    await this.client.connect(transport, { timeout: this.timeoutMs })
    this.connected = true
    this.log.info({ server: this.cfg.name, timeoutMs: this.timeoutMs }, 'mcp connected')
  }

  async listToolDefinitions(): Promise<ToolDefinition[]> {
    const { tools } = await this.client.listTools(undefined, { timeout: this.timeoutMs })
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      // MCP inputSchema 是完整 JSON Schema，可能含 $schema 等额外字段；Cast 到本契约结构
      inputSchema: t.inputSchema as unknown as ToolDefinition['inputSchema'],
      source: 'mcp' as const,
    }))
  }

  async registerTo(
    registry: ToolRegistry,
    pluginId: string,
    pluginName?: string,
  ): Promise<string[]> {
    const defs = await this.listToolDefinitions()
    const registered: string[] = []
    for (const def of defs) {
      const enriched = { ...def, pluginId, pluginName, source: 'mcp' as const }
      const handler: ToolHandler = async (args): Promise<CallToolResult> => {
        // SDK callTool 返回类型推断偏窄，cast 成宽松结构后规整为本契约的 content blocks
        const result = (await this.client.callTool({
          name: def.name,
          arguments: stripActionDescription(args),
        })) as {
          content?: ReadonlyArray<{ type?: string; text?: string } | Record<string, unknown>>
          isError?: boolean
        }
        return {
          content: (result.content ?? []).map((c) => {
            const b = c as { type?: string; text?: string }
            return b.type === 'text' && typeof b.text === 'string'
              ? { type: 'text' as const, text: b.text }
              : { type: 'text' as const, text: JSON.stringify(c) }
          }),
          isError: result.isError,
        }
      }
      registry.register(enriched, handler)
      registered.push(def.name)
    }
    this.log.info({ server: this.cfg.name, count: defs.length, pluginId }, 'mcp tools registered')
    return registered
  }

  get name(): string {
    return this.cfg.name
  }

  async close(): Promise<void> {
    if (this.connected) {
      await this.client.close()
      this.connected = false
    }
  }
}
