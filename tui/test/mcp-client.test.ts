// Task 1 单测：外部 MCP server 经 InMemoryTransport 连接，工具注册到 registry（source=mcp），经 executor 调用返回结果。
// fork 自 services/agent-service/test/mcp-client.test.ts，切换 TUI import（layerLogger + 本地 registry/executor）。
import { describe, expect, it } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { layerLogger } from '../src/logging/index.js'
import { McpConnection } from '../src/agent/mcp/mcp-client.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { ToolExecutor } from '../src/agent/tools/executor.js'

const log = layerLogger('test', 'test', 'basic')

async function setupMockMcp(): Promise<{ conn: McpConnection; close: () => Promise<void> }> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  const server = new McpServer({ name: 'mock-mcp', version: '1.0.0' })
  server.registerTool(
    'add',
    { description: '加法：a + b', inputSchema: { a: z.number(), b: z.number() } },
    async ({ a, b }) => ({ content: [{ type: 'text' as const, text: String(a + b) }] }),
  )
  await server.connect(serverT)
  const conn = new McpConnection({ name: 'mock', command: 'mock' }, log)
  await conn.connect(clientT)
  return {
    conn,
    close: async () => {
      await conn.close()
      await server.close()
    },
  }
}

describe('McpConnection', () => {
  it('列出外部 MCP 工具并注册到 registry（source=mcp），executor 调用返回结果', async () => {
    const { conn, close } = await setupMockMcp()
    const registry = new ToolRegistry()
    await conn.registerTo(registry, 'test-plugin', 'mock')
    expect(registry.get('add')?.definition.source).toBe('mcp')
    expect(registry.get('add')?.definition.pluginId).toBe('test-plugin')
    const executor = new ToolExecutor(registry, log)
    const r = await executor.call(
      'add',
      { a: 2, b: 3 },
      {
        requestId: 'r1',
        signal: new AbortController().signal,
      },
    )
    expect(r.content[0]).toEqual({ type: 'text', text: '5' })
    expect(r.isError).toBeFalsy()
    await close()
  })
})
