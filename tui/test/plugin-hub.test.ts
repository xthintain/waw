// Task 7 单测：PluginHubService 剪裁版 fork —— installLocalDir / load / unload / useCount /
// ensureToolAvailable / reapIdle（MCP 连接用注入 connectFn 的 InMemoryTransport，避免真拉进程）。
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { PluginHubService } from '../src/agent/plugin-hub/plugin-hub.js'
import {
  PluginHubStore,
  type StoredPluginHubEntry,
} from '../src/agent/plugin-hub/plugin-hub-store.js'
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

describe('PluginHubService 生命周期方法（Task 10）', () => {
  function setUp() {
    const dir = mkdtempSync(join(tmpdir(), 'wah-hub-'))
    const store = new PluginHubStore(join(dir, 'plugins.json'))
    const registry = new ToolRegistry()
    const hub = new PluginHubService(registry, store, {
      installDir: join(dir, 'p'),
      log,
      connectFn: fakeConn,
    })
    return { dir, store, registry, hub }
  }

  it('update：元数据入 store；loaded 时重连仍注册工具', async () => {
    const { dir, store, registry, hub } = setUp()
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    await hub.loadPlugin(entry.id)
    expect(registry.get('greet')).toBeDefined()
    const updated = await hub.update(entry.id, { description: '新描述' })
    expect(updated.description).toBe('新描述')
    expect(store.findById(entry.id)?.description).toBe('新描述')
    expect(hub.isLoaded(entry.id)).toBe(true)
    expect(registry.get('greet')).toBeDefined()
    await expect(hub.update('hub:builtin', {})).rejects.toThrow()
    await expect(hub.update('nope', {})).rejects.toThrow()
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('remove：摘工具/清 store/runtime/usage；builtin/env/不存在拒绝', async () => {
    const { dir, store, registry, hub } = setUp()
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    await hub.loadPlugin(entry.id)
    expect(registry.get('greet')).toBeDefined()
    hub.recordToolUse(entry.id)
    expect(hub.getUseCount(entry.id)).toBe(1)
    await hub.remove(entry.id)
    expect(store.findById(entry.id)).toBeUndefined()
    expect(registry.get('greet')).toBeUndefined()
    expect(hub.getUseCount(entry.id)).toBe(0)
    expect(hub.isLoaded(entry.id)).toBe(false)
    await expect(hub.remove('hub:builtin')).rejects.toThrow()
    await expect(hub.remove('env:x')).rejects.toThrow()
    await expect(hub.remove('nope')).rejects.toThrow()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reloadOne：已加载插件重连（工具仍在）；reloadAll 返回全量列表', async () => {
    const { dir, registry, hub } = setUp()
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    await hub.loadPlugin(entry.id)
    const r1 = await hub.reloadOne(entry.id)
    expect(r1.status).toBe('connected')
    expect(r1.loaded).toBe(true)
    expect(registry.get('greet')).toBeDefined()
    expect(hub.isLoaded(entry.id)).toBe(true)
    const all = await hub.reloadAll()
    expect(all.some((e) => e.id === entry.id)).toBe(true)
    await expect(hub.reloadOne('nope')).rejects.toThrow()
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('loadSummary：空 hub → {0,∞}；安装未加载仍 {0,∞}；loadPlugin 后 {1,∞}', async () => {
    const { dir, hub } = setUp()
    expect(hub.loadSummary()).toEqual({ loaded: 0, max: Number.POSITIVE_INFINITY })
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    expect(hub.loadSummary()).toEqual({ loaded: 0, max: Number.POSITIVE_INFINITY })
    await hub.loadPlugin(entry.id)
    expect(hub.loadSummary()).toEqual({ loaded: 1, max: Number.POSITIVE_INFINITY })
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('remove 不删 installDir 根；installLocalDir 拒绝越界 name（. / .. / 分隔符）', async () => {
    const { dir, store, hub } = setUp()
    const installRoot = join(dir, 'p')
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    const stored = store.findById(entry.id)!
    const next: StoredPluginHubEntry = {
      ...stored,
      config: {
        ...(stored.config as Record<string, unknown>),
        installPath: installRoot,
      } as unknown as StoredPluginHubEntry['config'],
    }
    store.upsert(next)
    await hub.remove(entry.id)
    expect(store.findById(entry.id)).toBeUndefined()
    expect(existsSync(installRoot)).toBe(true)
    await expect(hub.installLocalDir(dir, { name: '.' })).rejects.toThrow()
    await expect(hub.installLocalDir(dir, { name: '..' })).rejects.toThrow()
    await expect(hub.installLocalDir(dir, { name: 'a/b' })).rejects.toThrow()
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
})
