// 插件 Hub 单测：store 持久化 + install/update/remove（skill/plugin 无 MCP 连接）。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginHubStore } from '../src/business/plugin-hub/plugin-hub-store'
import { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import { ToolRegistry } from '../src/business/tools/tool-registry'
import { registerBuiltinTools, BUILTIN_PLUGIN_ID } from '../src/business/tools'
import * as localInstall from '../src/business/plugin-hub/plugin-local-install'

describe('PluginHubStore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'waw-hub-'))
  const file = join(dir, 'hub.json')
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('upsert 与 remove', () => {
    const store = new PluginHubStore(file)
    store.upsert({
      id: 'p1',
      kind: 'skill',
      name: 'my-skill',
      config: { path: '/skills/foo' },
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(store.load()).toHaveLength(1)
    expect(store.remove('p1')).toBe(true)
    expect(store.load()).toHaveLength(0)
  })
})

describe('PluginHubService', () => {
  let dir: string
  const prev = process.env.PLUGIN_HUB_STORE_PATH
  const prevInstall = process.env.PLUGIN_INSTALL_ROOT
  const prevSlots = process.env.PLUGIN_SLOT_STORE_PATH
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-hub-svc-'))
    process.env.PLUGIN_HUB_STORE_PATH = join(dir, 'hub.json')
    process.env.PLUGIN_INSTALL_ROOT = join(dir, 'plugins')
    process.env.PLUGIN_SLOT_STORE_PATH = join(dir, 'slots.json')
    process.env.PLUGIN_SLOT_REFRESH_MS = '0'
    process.env.PLUGIN_LOAD_RETRY_MS = '0'
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    if (prev === undefined) delete process.env.PLUGIN_HUB_STORE_PATH
    else process.env.PLUGIN_HUB_STORE_PATH = prev
    if (prevInstall === undefined) delete process.env.PLUGIN_INSTALL_ROOT
    else process.env.PLUGIN_INSTALL_ROOT = prevInstall
    if (prevSlots === undefined) delete process.env.PLUGIN_SLOT_STORE_PATH
    else process.env.PLUGIN_SLOT_STORE_PATH = prevSlots
    delete process.env.PLUGIN_MAX_LOADED
    delete process.env.PLUGIN_SLOT_REFRESH_MS
    delete process.env.PLUGIN_LOAD_RETRY_MS
    vi.restoreAllMocks()
  })

  it('激活无挤出：可同时保留全部已安装插件', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    const a = await hub.install({
      kind: 'skill',
      name: 'skill-a',
      config: { path: '/a' },
    })
    const b = await hub.install({
      kind: 'skill',
      name: 'skill-b',
      config: { path: '/b' },
    })
    expect(hub.getLoadedQueue()).toEqual([a.id, b.id])
    hub.recordToolUse(a.id)
    hub.recordToolUse(a.id)
    const c = await hub.install({
      kind: 'skill',
      name: 'skill-c',
      config: { path: '/c' },
    })
    expect(hub.getLoadedQueue()).toEqual([a.id, b.id, c.id])
    expect(hub.isLoaded(b.id)).toBe(true)
    expect(hub.get(b.id)?.loaded).toBe(true)
  })

  it('refreshSlotsByUsage 激活全部已安装', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    const a = await hub.install({ kind: 'skill', name: 'ra', config: { path: '/ra' } })
    const b = await hub.install({ kind: 'skill', name: 'rb', config: { path: '/rb' } })
    hub.recordToolUse(a.id)
    hub.recordToolUse(a.id)
    hub.recordToolUse(a.id)
    await hub.refreshSlotsByUsage('webui')
    expect(hub.getLoadedQueue().sort()).toEqual([a.id, b.id].sort())
    expect(hub.isLoaded(b.id)).toBe(true)
  })

  it('retryFailedLoads 无 error 时不重试', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])
    await hub.install({ kind: 'skill', name: 'ok', config: { path: '/ok' } })
    const r = await hub.retryFailedLoads()
    expect(r.retried).toEqual([])
    expect(r.recovered).toEqual([])
  })

  it('refreshSlotsByUsage 修复槽位幽灵态（queue 有、runtime 无）', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])
    const skill = await hub.install({ kind: 'skill', name: 'ghost', config: { path: '/ghost' } })
    expect(hub.isLoaded(skill.id)).toBe(true)

    const runtime = (hub as unknown as { runtime: Map<string, { status: string }> }).runtime
    runtime.delete(skill.id)
    expect(runtime.has(skill.id)).toBe(false)

    await hub.refreshSlotsByUsage('webui')
    expect(runtime.has(skill.id)).toBe(true)
    expect(hub.get(skill.id)?.status).toBe('installed')
    expect(hub.get(skill.id)?.loaded).toBe(true)
  })

  it('幽灵 MCP（queue 有、runtime 无）list 提示可重连，retry 会纳入', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])
    const skill = await hub.install({ kind: 'skill', name: 'holder', config: { path: '/h' } })

    // 把 skill 槽位改造成「MCP 幽灵」：改 store kind + 清 runtime
    const store = hub as unknown as {
      store: {
        findById: (id: string) => {
          id: string
          kind: string
          name: string
          config: unknown
          installedAt: string
          updatedAt: string
        }
        upsert: (e: unknown) => void
      }
      runtime: Map<string, unknown>
      slots: { queue: string[] }
    }
    const prev = store.store.findById(skill.id)!
    store.store.upsert({
      ...prev,
      kind: 'mcp',
      config: { command: 'false', args: [], installSource: 'local' },
    })
    store.runtime.delete(skill.id)

    const entry = hub.get(skill.id)!
    expect(entry.loaded).toBe(true)
    expect(entry.status).toBe('error')
    expect(entry.statusMessage).toMatch(/未连接/)

    const r = await hub.retryFailedLoads()
    expect(r.retried).toContain(skill.id)
    // command=false 会连接失败，但不应再是无 runtime 的幽灵态
    expect(store.runtime.has(skill.id)).toBe(true)
    expect(hub.get(skill.id)?.status).toBe('error')
    expect(hub.get(skill.id)?.statusMessage).toBeTruthy()
  })

  it('list 含内置；install skill；update；remove', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    const list0 = hub.list()
    expect(list0.some((e) => e.id === BUILTIN_PLUGIN_ID)).toBe(true)

    const skill = await hub.install({
      kind: 'skill',
      name: 'demo-skill',
      description: '测试 skill',
      config: { path: '.cursor/skills/demo/SKILL.md', host: 'cursor' },
    })
    expect(skill.status).toBe('installed')
    expect(skill.toolCount).toBe(0)

    const updated = await hub.update(skill.id, {
      description: '更新说明',
      config: { path: '.cursor/skills/demo-v2/SKILL.md', host: 'cursor' },
    })
    expect(updated.description).toBe('更新说明')

    await hub.remove(skill.id)
    expect(hub.get(skill.id)).toBeUndefined()
  })

  it('不可删除内置', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await expect(hub.remove(BUILTIN_PLUGIN_ID)).rejects.toThrow(/readonly|cannot/)
  })

  it('installFromRef 本地安装并持久化 MCP 配置', async () => {
    vi.spyOn(localInstall, 'installNpmPackage').mockImplementation(
      async ({ entryId, packageName }) => {
        const installPath = join(dir, 'plugins', entryId)
        mkdirSync(join(installPath, 'node_modules', packageName), { recursive: true })
        writeFileSync(
          join(installPath, 'package.json'),
          JSON.stringify({ dependencies: { '@modelcontextprotocol/sdk': '^1' } }),
        )
        return {
          installPath,
          resolvedVersion: '1.0.0',
          command: process.execPath,
          args: [join(installPath, 'node_modules', packageName, 'index.js')],
        }
      },
    )
    vi.spyOn(localInstall, 'ensureLocalInstallConfig').mockImplementation(async (_id, cfg) => cfg)
    vi.spyOn(localInstall, 'removeLocalInstall').mockResolvedValue(undefined)

    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    const entry = await hub.installFromRef({ ref: 'browser-use-mcp', name: 'browser-use' })
    expect(entry.kind).toBe('mcp')
    expect(entry.name).toBe('browser-use')
    const cfg = entry.config as import('@waw/shared-types').McpHubConfig
    expect(cfg.installSource).toBe('npm')
    expect(cfg.packageRef).toBe('browser-use-mcp')
    expect(cfg.installPath).toContain(entry.id)
    expect(cfg.resolvedVersion).toBe('1.0.0')
    expect(cfg.command).toBe(process.execPath)
    expect(['connected', 'error']).toContain(entry.status)

    await hub.remove(entry.id)
    expect(localInstall.removeLocalInstall).toHaveBeenCalled()
  })

  it('agentInstall 预设接口', async () => {
    vi.spyOn(localInstall, 'installNpmPackage').mockImplementation(
      async ({ entryId, packageName }) => {
        const installPath = join(dir, 'plugins', entryId)
        mkdirSync(join(installPath, 'node_modules', packageName), { recursive: true })
        writeFileSync(
          join(installPath, 'package.json'),
          JSON.stringify({ mcpServers: { x: { command: 'node' } } }),
        )
        return {
          installPath,
          resolvedVersion: '0.1.0',
          command: process.execPath,
          args: [join(installPath, 'node_modules', packageName, 'index.js')],
        }
      },
    )
    vi.spyOn(localInstall, 'ensureLocalInstallConfig').mockImplementation(async (_id, cfg) => cfg)
    vi.spyOn(localInstall, 'removeLocalInstall').mockResolvedValue(undefined)

    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    const entry = await hub.agentInstall({
      ref: 'browser-use-mcp',
      name: 'browser-use-test',
      requestedBy: 'agent',
    })
    expect(entry.name).toBe('browser-use-test')
    const cfg = entry.config as import('@waw/shared-types').McpHubConfig
    expect(cfg.installSource).toBe('npm')
    expect(cfg.packageRef).toBe('browser-use-mcp')
    expect(cfg.installPath).toBeTruthy()

    await hub.remove(entry.id)
  })

  it('reloadAll / reloadOne 对 skill 可刷新状态', async () => {
    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    const skill = await hub.install({
      kind: 'skill',
      name: 'reload-skill',
      config: { path: '.cursor/skills/r/SKILL.md', host: 'cursor' },
    })
    const one = await hub.reloadOne(skill.id)
    expect(one.id).toBe(skill.id)
    expect(one.status).toBe('installed')

    const all = await hub.reloadAll()
    expect(all.some((e) => e.id === skill.id)).toBe(true)

    await hub.remove(skill.id)
  })
})

/**
 * 回归：reload 覆盖 skill 的「重新登记 + SKILL.md 描述刷新」，
 * 并在变更后触发 plugins_updated 广播（Bug 1 + Bug 2 后端侧）。
 */
import { setPluginsUpdatedBroadcast } from '../src/business/plugin-hub/plugin-event-bus'

describe('PluginHubService reload 回归', () => {
  let dir: string
  const prev = process.env.PLUGIN_HUB_STORE_PATH
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-hub-reload-'))
    process.env.PLUGIN_HUB_STORE_PATH = join(dir, 'hub.json')
    process.env.PLUGIN_INSTALL_ROOT = join(dir, 'plugins')
    process.env.PLUGIN_SLOT_STORE_PATH = join(dir, 'slots.json')
    process.env.PLUGIN_SLOT_REFRESH_MS = '0'
    process.env.PLUGIN_LOAD_RETRY_MS = '0'
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    if (prev === undefined) delete process.env.PLUGIN_HUB_STORE_PATH
    else process.env.PLUGIN_HUB_STORE_PATH = prev
    setPluginsUpdatedBroadcast(null)
    vi.restoreAllMocks()
  })

  it('reloadAll 覆盖所有已安装（含未入队）+ 刷新 skill 描述 + 触发广播', async () => {
    // 建一个真实 SKILL.md，frontmatter 带 name/description
    const skillDir = join(dir, 'skills', 'webflow')
    mkdirSync(skillDir, { recursive: true })
    const md = join(skillDir, 'SKILL.md')
    writeFileSync(md, '---\nname: webflow-skill\ndescription: 新技能描述\n---\n\n# 流程\n')

    const broadcasts: Array<{ ts: number; reason?: string }> = []
    setPluginsUpdatedBroadcast((p) => broadcasts.push(p))

    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    const hub = new PluginHubService(registry)
    await hub.bootstrap([])

    // 安装时故意不给 description（期望 reload 后从 SKILL.md frontmatter 补齐）
    const skill = await hub.install({
      kind: 'skill',
      name: 'unrefreshed',
      config: { path: md, host: 'claude' },
    })
    expect(hub.get(skill.id)?.description).toBeUndefined()

    // reloadAll：所有已安装项被重新登记，并刷新描述
    const before = broadcasts.length
    await hub.reloadAll()
    const afterReload = hub.get(skill.id)
    expect(afterReload?.loaded).toBe(true)
    expect(afterReload?.description).toBe('新技能描述')
    expect(afterReload?.name).toBe('webflow-skill')
    // reload 触发 plugins_updated 广播
    expect(broadcasts.length).toBeGreaterThan(before)
    expect(broadcasts[broadcasts.length - 1]?.reason).toBe('reload_all')
  })
})
