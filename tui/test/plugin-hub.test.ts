// Task 7 单测：PluginHubService 剪裁版 fork —— installLocalDir / load / unload / useCount /
// ensureToolAvailable / reapIdle（MCP 连接用注入 connectFn 的 InMemoryTransport，避免真拉进程）。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { PluginHubService } from '../src/agent/plugin-hub/plugin-hub.js'
import { PluginHubStore } from '../src/agent/plugin-hub/plugin-hub-store.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { McpConnection, type McpServerConfig } from '../src/agent/mcp/mcp-client.js'
import { layerLogger } from '../src/logging/index.js'

const log = layerLogger('test', 'test', 'basic')

async function fakeConn(
  reg: ToolRegistry,
  cfg: McpServerConfig,
  pluginId: string,
): Promise<McpConnection> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  const server = new McpServer({ name: cfg.name, version: '1.0.0' })
  server.registerTool(
    'greet',
    { description: 'greet', inputSchema: { name: z.string() } },
    async ({ name }) => ({ content: [{ type: 'text' as const, text: `hi ${name}` }] }),
  )
  await server.connect(serverT)
  const conn = new McpConnection(cfg, log)
  await conn.connect(clientT)
  await conn.registerTo(reg, pluginId, cfg.name)
  return conn
}

describe('PluginHubService', () => {
  it('installLocalDir → 元数据入 store；loadPlugin 拉起连接并注册工具；unload 级联卸载；useCount 累加', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-hub-'))
    const store = new PluginHubStore(join(dir, 'plugins.json'))
    const registry = new ToolRegistry()
    const hub = new PluginHubService(registry, store, {
      installDir: join(dir, 'p'),
      log,
      connectFn: fakeConn,
    })
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    expect(entry.id).toBeTruthy()
    expect(store.findById(entry.id)?.name).toBe('demo')
    const loaded = await hub.loadPlugin(entry.id)
    expect(loaded.entry.status).toBe('connected')
    expect(registry.get('greet')).toBeDefined()
    // executor 的 PluginHubLike 契约（ensure/note/record 四面）逐一可用
    hub.noteExternalCallStart(entry.id)
    hub.noteExternalCallEnd(entry.id)
    hub.recordToolUse(entry.id)
    expect(hub.getUseCount(entry.id)).toBe(1)
    await hub.unloadPlugin(entry.id)
    expect(registry.get('greet')).toBeUndefined()
    expect(hub.isLoaded(entry.id)).toBe(false)
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('ensureToolAvailable 未找到工具抛错；reapIdle 空跑返回 []', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-hub-'))
    const store = new PluginHubStore(join(dir, 'plugins.json'))
    const registry = new ToolRegistry()
    const hub = new PluginHubService(registry, store, {
      installDir: join(dir, 'p'),
      log,
      connectFn: fakeConn,
    })
    await expect(hub.ensureToolAvailable('nope::nope')).rejects.toThrow()
    expect(await hub.reapIdle()).toEqual([])
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
})
