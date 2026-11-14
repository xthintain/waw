// P2 单测：外部 MCP server 经 InMemoryTransport 连接，工具注册到 registry，经 executor 调用返回结果。
import { describe, expect, it } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import pino from 'pino'
import { McpConnection } from '../src/business/mcp/mcp-client'
import { ToolExecutor } from '../src/business/tools/surface/tool-executor'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'

const silent = pino({ level: 'silent' })

async function setupMockMcp(): Promise<{ conn: McpConnection; close: () => Promise<void> }> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  const server = new McpServer({ name: 'mock-mcp', version: '1.0.0' })
  server.registerTool(
    'add',
    { description: '加法：a + b', inputSchema: { a: z.number(), b: z.number() } },
    async ({ a, b }) => ({ content: [{ type: 'text' as const, text: String(a + b) }] }),
  )
  await server.connect(serverT)
  const conn = new McpConnection({ name: 'mock', command: 'mock' }, silent)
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
    expect(registry.get('add')?.definition.description).toBe('加法：a + b')

    const executor = new ToolExecutor(registry, silent)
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
