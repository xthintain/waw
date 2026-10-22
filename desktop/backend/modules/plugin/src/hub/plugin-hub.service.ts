// PluginHubService：MCP / Skill / Plugin 聚合 Hub —— 安装目录 + 进程生命周期。
// 启动只检查不拉起；tool::load / 实际调用才启用 stdio；闲置 15 分钟关进程。
// 对模型广告面仍由 RunToolSurface + search_tools / load_tools 负责。
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Injectable, Optional } from '@nestjs/common'
import type {
  AgentInstallPluginRequest,
  InstallPluginRefRequest,
  InstallPluginRequest,
  ImportPluginsRequest,
  ImportPluginsResult,
  McpHubConfig,
  PluginHubConfig,
  PluginHubEntry,
  PluginHubStatus,
  PluginKind,
  PluginPackageConfig,
  ResolvePluginRefResult,
  SearchPluginRefResult,
  SkillHubConfig,
  UpdatePluginRequest,
} from '@desktop/shared-types'
import type { McpServerConfig } from '../mcp/mcp-client'
import { McpConnection } from '../mcp/mcp-client'
import { connectMcpServer } from '../mcp/register-mcp'
import { ToolRegistry } from '@desktop/tool/tool-registry'
import { BUILTIN_PLUGIN_ID } from '@desktop/tool/builtin-ids'
import { HOOK_LINE_COUNT_GUARD_ID, HOOK_SYNTAX_GUARD_ID } from '@desktop/hooks/code-guard-hooks'
import { PluginHubStore, type StoredPluginHubEntry } from './plugin-hub-store'
import { LOCAL_INSTALL_PENDING_COMMAND, mergeMcpEnv, resolvePluginRef } from './plugin-ref-resolver'
import {
  ensureLocalInstallConfig,
  getPluginInstallRoot,
  installNpmPackage,
  removeLocalInstall,
} from './plugin-local-install'
import { searchNpmPackages } from './npm-search'
import {
  bumpUsage,
  emptySlotState,
  PluginSlotStore,
  type PluginSlotState,
} from './plugin-load-slots'
import { parsePluginImportContent } from './import/parse-plugin-import'
import { emitPluginsUpdated } from './plugin-event-bus'
import { readSkillFrontmatter } from './skill-meta'
import { classifyPackage } from './classify-package'
import {
  inspectCommand,
  inspectStoredPlugin,
  pluginIdleCheckMs,
  pluginIdleTtlMs,
  readDiscoveredTools,
  shouldIdleUnload,
  withDiscoveredTools,
} from './plugin-runtime-lifecycle'
import { PrismaService } from '@desktop/host/db/prisma.service'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'plugin-hub' })

/**
 * 读取宿主目录 plugin manifest（.claude-plugin/plugin.json / plugin.json / plugins.json）。
 * 命中则视为 plugin（聚合多个子 skill 为一本书）。
 */
function readPluginManifest(dir: string): { name?: string; description?: string } | null {
  const candidates = [
    join(dir, '.claude-plugin', 'plugin.json'),
    join(dir, 'plugin.json'),
    join(dir, 'plugins.json'),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const d = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
      return {
        name: typeof d.name === 'string' ? d.name : undefined,
        description: typeof d.description === 'string' ? d.description : undefined,
      }
    } catch {
      return null
    }
  }
  return null
}

export interface PluginHubRuntimeState {
  status: PluginHubStatus
  statusMessage?: string
  connection?: McpConnection
  lastUsedAt?: number
  inFlight?: number
}

export interface PluginDiscoveryHit {
  source: 'installed' | 'npm'
  id?: string
  name: string
  kind?: PluginKind
  description?: string
  packageRef?: string
  version?: string
  loaded?: boolean
  useCount?: number
  score?: number
}

@Injectable()
export class PluginHubService {
  private readonly store: PluginHubStore
  private readonly slotStore: PluginSlotStore
  private readonly runtime = new Map<string, PluginHubRuntimeState>()
  private slots: PluginSlotState
  private bootstrapped = false
  private refreshTimer: ReturnType<typeof setInterval> | null = null
  private loadRetryTimer: ReturnType<typeof setInterval> | null = null
  /** env MCP 配置缓存，供失败重连 */
  private readonly envConfigs = new Map<string, McpServerConfig>()
  /** env MCP 最近一次列出的工具（配置本身不落盘 discoveredTools） */
  private readonly envToolIndex = new Map<string, Array<{ name: string; description?: string }>>()
  /** 串行化槽位刷新 / 重连，避免并发 disconnect 留下幽灵态 */
  private lifecycleChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly registry: ToolRegistry,
    @Optional() prisma?: PrismaService,
  ) {
    const path = process.env.PLUGIN_HUB_STORE_PATH ?? 'data/plugin-hub.json'
    const slotPath = process.env.PLUGIN_SLOT_STORE_PATH ?? 'data/plugin-slots.json'
    this.store = new PluginHubStore(path, prisma)
    this.slotStore = new PluginSlotStore(slotPath, prisma)
    this.slots = emptySlotState()
  }

  /** 启动：检查已安装/env 配置，不拉起外部进程。 */
  async bootstrap(envMcpServers: McpServerConfig[]): Promise<void> {
    if (this.bootstrapped) return
    this.bootstrapped = true
    await this.store.ready()
    await this.slotStore.ready()
    this.slots = this.slotStore.load()
    this.slots.queue = []
    this.persistSlots()

    await this.inspectCatalog('bootstrap')

    const storedNames = new Set(this.store.load().map((e) => e.name))
    for (const cfg of envMcpServers) {
      if (storedNames.has(cfg.name)) continue
      const id = `env:${cfg.name}`
      this.envConfigs.set(id, cfg)
      const inspected = inspectCommand(cfg.command, undefined)
      this.runtime.set(id, {
        status: inspected.ok ? 'installed' : 'error',
        statusMessage: inspected.message,
      })
    }

    this.startIdleReaper()
    this.startPeriodicLoadRetry()
  }

  /**
   * 只检查目录/命令是否可启动，不拉起进程。
   * 兼容旧 API：WebUI POST /plugin-hub/refresh-slots。
   */
  async refreshSlotsByUsage(
    reason: 'bootstrap' | 'webui' | 'interval' | string,
  ): Promise<PluginHubEntry[]> {
    return this.inspectCatalog(reason)
  }

  async inspectCatalog(reason: string): Promise<PluginHubEntry[]> {
    return this.withLifecycleLock(async () => {
      for (const stored of this.store.load()) {
        if (this.isProcessLive(stored.id)) continue
        const inspected = inspectStoredPlugin(stored)
        this.runtime.set(stored.id, {
          status: inspected.ok ? 'installed' : 'error',
          statusMessage: inspected.message,
        })
      }
      for (const [id, cfg] of this.envConfigs) {
        if (this.isProcessLive(id)) continue
        const inspected = inspectCommand(cfg.command, undefined)
        this.runtime.set(id, {
          status: inspected.ok ? 'installed' : 'error',
          statusMessage: inspected.message,
        })
      }
      await this.reapIdleLocked()
      log.info({ reason, installed: this.store.load().length }, 'plugin catalog inspected')
      return this.list()
    })
  }

  private startIdleReaper(): void {
    if (this.refreshTimer) return
    const raw = process.env.PLUGIN_IDLE_CHECK_MS ?? process.env.PLUGIN_SLOT_REFRESH_MS
    if (raw === '0') {
      log.info('plugin idle reaper disabled')
      return
    }
    const ms = pluginIdleCheckMs()
    this.refreshTimer = setInterval(() => {
      void this.withLifecycleLock(() => this.reapIdleLocked()).catch((err) => {
        log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'plugin idle reap failed',
        )
      })
    }, ms)
    this.refreshTimer.unref?.()
    log.info({ checkMs: ms, idleMs: pluginIdleTtlMs() }, 'plugin idle reaper started')
  }

  /** 闲置超时且无在途调用的 MCP 进程关闭。 */
  async reapIdle(): Promise<string[]> {
    return this.withLifecycleLock(() => this.reapIdleLocked())
  }

  private async reapIdleLocked(): Promise<string[]> {
    const idleMs = pluginIdleTtlMs()
    const now = Date.now()
    const closed: string[] = []
    for (const id of [...this.slots.queue]) {
      const rt = this.runtime.get(id)
      if (!rt?.connection) continue
      if (!shouldIdleUnload(rt.lastUsedAt, rt.inFlight ?? 0, now, idleMs)) continue
      log.info({ pluginId: id, idleMs }, 'plugin idle unload')
      await this.deactivatePlugin(id)
      closed.push(id)
    }
    for (const [id, rt] of [...this.runtime]) {
      if (!id.startsWith('env:') || !rt.connection) continue
      if (!shouldIdleUnload(rt.lastUsedAt, rt.inFlight ?? 0, now, idleMs)) continue
      log.info({ pluginId: id, idleMs }, 'env mcp idle unload')
      await this.disconnectMcp(id)
      const cfg = this.envConfigs.get(id)
      this.runtime.set(id, {
        status: 'installed',
        statusMessage: '闲置已关闭进程；下次 tool::load 再启用',
      })
      if (cfg) this.envConfigs.set(id, cfg)
      closed.push(id)
    }
    if (closed.length) this.persistSlots()
    return closed
  }

  /**
   * 已加载但未真正连上的插件定期重试（含 env MCP）。
   * 覆盖：status=error，以及槽位有登记但 runtime 丢失的幽灵态。
   */
  async retryFailedLoads(): Promise<{ retried: string[]; recovered: string[] }> {
    return this.withLifecycleLock(async () => {
      const targets: string[] = []
      for (const id of this.slots.queue) {
        if (this.needsReconnect(id)) targets.push(id)
      }
      for (const [id, rt] of this.runtime) {
        if (
          id.startsWith('env:') &&
          rt.status === 'error' &&
          rt.lastUsedAt &&
          !targets.includes(id)
        ) {
          targets.push(id)
        }
      }

      const recovered: string[] = []
      for (const id of targets) {
        try {
          if (id.startsWith('env:')) {
            const cfg = this.envConfigs.get(id)
            if (!cfg) continue
            await this.disconnectMcp(id)
            await this.connectEnvMcp(id, cfg)
          } else {
            const stored = this.store.findById(id)
            if (!stored || stored.kind !== 'mcp') continue
            await this.disconnectMcp(id)
            await this.connectStoredMcp(stored)
          }
          if (this.runtime.get(id)?.status === 'connected') {
            recovered.push(id)
          }
        } catch (err) {
          log.warn(
            { pluginId: id, err: err instanceof Error ? err.message : String(err) },
            'plugin load retry failed',
          )
        }
      }

      if (targets.length > 0) {
        log.info(
          { retried: targets.length, recovered: recovered.length, ids: targets },
          'plugin load retry tick',
        )
      }
      return { retried: targets, recovered }
    })
  }

  private startPeriodicLoadRetry(): void {
    if (this.loadRetryTimer) return
    const ms = Number(process.env.PLUGIN_LOAD_RETRY_MS ?? 5 * 60 * 1000)
    if (!Number.isFinite(ms) || ms <= 0) {
      log.info('plugin load retry disabled')
      return
    }
    this.loadRetryTimer = setInterval(() => {
      void this.retryFailedLoads().catch((err) => {
        log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'plugin load retry interval failed',
        )
      })
    }, ms)
    this.loadRetryTimer.unref?.()
    log.info({ ms }, 'plugin load retry started')
  }

  list(): PluginHubEntry[] {
    const entries: PluginHubEntry[] = [this.buildBuiltinEntry(), ...this.buildHookEntries()]
    for (const stored of this.store.load()) {
      entries.push(this.toHubEntry(stored))
    }
    for (const [id, rt] of this.runtime) {
      if (id.startsWith('env:') && !entries.some((e) => e.id === id)) {
        const name = id.slice('env:'.length)
        entries.push(this.envOnlyEntry(id, name, rt))
      }
    }
    return entries
  }

  get(id: string): PluginHubEntry | undefined {
    if (id === BUILTIN_PLUGIN_ID) return this.buildBuiltinEntry()
    const hook = this.buildHookEntries().find((e) => e.id === id)
    if (hook) return hook
    const stored = this.store.findById(id)
    if (stored) return this.toHubEntry(stored)
    const rt = this.runtime.get(id)
    if (rt && id.startsWith('env:')) {
      return this.envOnlyEntry(id, id.slice('env:'.length), rt)
    }
    return undefined
  }

  isLoaded(id: string): boolean {
    if (id === BUILTIN_PLUGIN_ID) return true
    return this.isProcessLive(id)
  }

  private isProcessLive(id: string): boolean {
    const rt = this.runtime.get(id)
    if (id.startsWith('env:')) return Boolean(rt?.connection && rt.status === 'connected')
    if (this.slots.queue.includes(id) && rt?.status === 'connected' && rt.connection) return true
    const stored = this.store.findById(id)
    if (stored && stored.kind !== 'mcp') return this.slots.queue.includes(id)
    return false
  }

  getLoadedQueue(): string[] {
    return [...this.slots.queue]
  }

  getUseCount(id: string): number {
    return this.slots.usage[id] ?? 0
  }

  /** 工具执行后累计使用频率（仅 Hub 插件槽位） */
  recordToolUse(pluginId: string | undefined): void {
    if (!pluginId || pluginId === BUILTIN_PLUGIN_ID) return
    this.touchRuntime(pluginId)
    if (pluginId.startsWith('env:')) return
    if (!this.store.findById(pluginId)) return
    this.slots.usage = bumpUsage(this.slots.usage, pluginId)
    this.persistSlots()
  }

  noteExternalCallStart(pluginId: string | undefined): void {
    if (!pluginId || pluginId === BUILTIN_PLUGIN_ID) return
    const rt = this.runtime.get(pluginId)
    if (!rt) return
    rt.inFlight = (rt.inFlight ?? 0) + 1
    rt.lastUsedAt = Date.now()
  }

  noteExternalCallEnd(pluginId: string | undefined): void {
    if (!pluginId || pluginId === BUILTIN_PLUGIN_ID) return
    const rt = this.runtime.get(pluginId)
    if (!rt) return
    rt.inFlight = Math.max(0, (rt.inFlight ?? 0) - 1)
    rt.lastUsedAt = Date.now()
  }

  listCachedBriefs(): Array<{
    name: string
    brief: string
    pluginId?: string
    pluginName?: string
  }> {
    const out: Array<{ name: string; brief: string; pluginId?: string; pluginName?: string }> = []
    const brief = (d?: string) => {
      const t = (d ?? '').replace(/\s+/g, ' ').trim()
      if (!t) return '（无说明）'
      return t.length <= 48 ? t : `${t.slice(0, 48)}…`
    }
    for (const stored of this.store.load()) {
      for (const t of readDiscoveredTools(stored.config)) {
        out.push({
          name: t.name,
          brief: brief(t.description),
          pluginId: stored.id,
          pluginName: stored.name,
        })
      }
    }
    for (const [id, tools] of this.envToolIndex) {
      const name = id.slice('env:'.length)
      for (const t of tools) {
        out.push({
          name: t.name,
          brief: brief(t.description),
          pluginId: id,
          pluginName: name,
        })
      }
    }
    return out
  }

  findPluginIdForToolName(toolName: string): string | undefined {
    const live = this.registry.get(toolName)
    if (live?.definition.pluginId) return live.definition.pluginId
    const name = toolName.trim()
    for (const stored of this.store.load()) {
      if (readDiscoveredTools(stored.config).some((t) => t.name === name)) return stored.id
    }
    for (const [id, tools] of this.envToolIndex) {
      if (tools.some((t) => t.name === name)) return id
    }
    return undefined
  }

  async ensureToolAvailable(toolName: string): Promise<void> {
    const pluginId = this.findPluginIdForToolName(toolName)
    if (!pluginId || pluginId === BUILTIN_PLUGIN_ID) return
    await this.ensurePluginLive(pluginId)
  }

  async ensurePluginLive(id: string): Promise<void> {
    if (id === BUILTIN_PLUGIN_ID) return
    await this.withLifecycleLock(async () => {
      if (this.isProcessLive(id)) {
        this.touchRuntime(id)
        return
      }
      if (id.startsWith('env:')) {
        const cfg = this.envConfigs.get(id)
        if (!cfg) throw new Error(`plugin not found: ${id}`)
        await this.connectEnvMcp(id, cfg)
        if (!this.isProcessLive(id)) {
          throw new Error(this.runtime.get(id)?.statusMessage ?? `failed to start ${id}`)
        }
        this.touchRuntime(id)
        return
      }
      await this.activatePlugin(id)
      this.persistSlots()
      if (this.store.findById(id)?.kind === 'mcp' && !this.isProcessLive(id)) {
        throw new Error(this.runtime.get(id)?.statusMessage ?? `failed to start ${id}`)
      }
      this.touchRuntime(id)
    })
  }

  private touchRuntime(id: string): void {
    const rt = this.runtime.get(id)
    if (rt) rt.lastUsedAt = Date.now()
  }

  /**
   * 激活已安装插件（连接 MCP / 登记 skill）；无数量上限、不挤出。
   * 注意：激活不等于对模型广告完整 schema——需 load_tools。
   */
  /**
   * 启用外部插件进程（MCP stdio）。skill/plugin 无进程，只刷新检查态。
   */
  async loadPlugin(id: string): Promise<{ entry: PluginHubEntry; evicted?: string }> {
    if (id === BUILTIN_PLUGIN_ID) {
      return { entry: this.buildBuiltinEntry() }
    }
    await this.ensurePluginLive(id)
    emitPluginsUpdated('load')
    const entry = this.get(id)
    if (!entry) throw new Error(`plugin not found: ${id}`)
    return { entry }
  }

  async unloadPlugin(id: string): Promise<void> {
    if (id === BUILTIN_PLUGIN_ID || id.startsWith('env:')) {
      throw new Error('cannot unload builtin/env plugin')
    }
    if (!this.slots.queue.includes(id)) return
    await this.deactivatePlugin(id)
    this.persistSlots()
    emitPluginsUpdated('unload')
  }

  /** 搜索已安装 + npm；可 loadId / loadRef 主动加载（npm 未安装则先本地安装） */
  async discoverPlugins(opts: {
    q: string
    limit?: number
    loadId?: string
    loadRef?: string
    version?: string
  }): Promise<{
    query: string
    hits: PluginDiscoveryHit[]
    loaded?: PluginHubEntry
    evicted?: string
  }> {
    const query = opts.q.trim()
    if (!query) throw new Error('q is required')
    const limit = Math.min(Math.max(1, opts.limit ?? 12), 30)
    const qLower = query.toLowerCase()

    const installedHits: PluginDiscoveryHit[] = this.store
      .load()
      .filter((e) => {
        const cfg = e.config as McpHubConfig & { path?: string; packageRef?: string }
        const hay = [e.name, e.description, cfg.packageRef, cfg.path, e.kind]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return hay.includes(qLower)
      })
      .map((e) => ({
        source: 'installed' as const,
        id: e.id,
        name: e.name,
        kind: e.kind,
        description: e.description,
        packageRef: (e.config as { packageRef?: string }).packageRef,
        loaded: this.isLoaded(e.id),
        useCount: this.getUseCount(e.id),
        score: 1,
      }))

    const npmHits: PluginDiscoveryHit[] = (await searchNpmPackages(query, limit)).map((h) => ({
      source: 'npm' as const,
      name: h.name,
      packageRef: h.name,
      version: h.version,
      description: h.description,
      score: h.score,
      loaded: this.store.load().some((e) => {
        const ref = (e.config as McpHubConfig).packageRef
        return ref === h.name && this.isLoaded(e.id)
      }),
    }))

    const hits = [...installedHits, ...npmHits].slice(0, limit)

    let loaded: PluginHubEntry | undefined
    let evicted: string | undefined
    if (opts.loadId) {
      const r = await this.loadPlugin(opts.loadId)
      loaded = r.entry
      evicted = r.evicted
    } else if (opts.loadRef) {
      const ref = opts.loadRef.trim()
      const existing = this.store.load().find((e) => {
        const cfg = e.config as McpHubConfig
        return cfg.packageRef === ref || e.name === ref
      })
      if (existing) {
        const r = await this.loadPlugin(existing.id)
        loaded = r.entry
        evicted = r.evicted
      } else {
        const installed = await this.installFromRef({
          ref,
          version: opts.version,
        })
        loaded = installed
        evicted = undefined
      }
    }

    return { query, hits, loaded, evicted }
  }

  async install(body: InstallPluginRequest): Promise<PluginHubEntry> {
    this.assertConfig(body.kind, body.config)
    if (this.store.findByName(body.name)) {
      throw new Error(`plugin name already exists: ${body.name}`)
    }
    if (
      body.name === '内置工具' ||
      body.name === 'SyntaxGuard（语法自动检查）' ||
      body.name === 'LineCountGuard（行数守卫）'
    ) {
      throw new Error('reserved plugin name')
    }

    const now = new Date().toISOString()
    let config = body.config
    const id = randomUUID()

    if (body.kind === 'mcp') {
      const mcp = body.config as McpHubConfig
      if (mcp.installSource === 'npm' && mcp.packageRef) {
        const installed = await installNpmPackage({
          entryId: id,
          packageName: mcp.packageRef,
          version: mcp.version,
        })
        config = {
          ...mcp,
          installPath: installed.installPath,
          resolvedVersion: installed.resolvedVersion,
          command: installed.command,
          args: installed.args,
        }
      }
    }

    const stored: StoredPluginHubEntry = {
      id,
      kind: body.kind,
      name: body.name,
      description: body.description,
      config,
      installedAt: now,
      updatedAt: now,
    }
    this.store.upsert(stored)

    if (body.kind !== 'mcp') {
      const inspected = inspectStoredPlugin(stored)
      this.runtime.set(stored.id, {
        status: inspected.ok ? 'installed' : 'error',
        statusMessage: inspected.message,
      })
    } else {
      const inspected = inspectStoredPlugin(stored)
      this.runtime.set(stored.id, {
        status: inspected.ok ? 'installed' : 'error',
        statusMessage: inspected.message,
      })
    }

    emitPluginsUpdated('install')
    return this.toHubEntry(this.store.findById(id) ?? stored)
  }

  /**
   * 以宿主目录为单位整体复制为"书"条目：cp -r <sourcePath> → data/plugins/<name>，
   * 扫描 skills/ 子目录收集子 skill 元数据，登记为一个 kind=skill 的书籍条目。
   */
  async installHostDir(body: {
    name: string
    sourcePath: string
    description?: string
  }): Promise<PluginHubEntry> {
    const name = body.name.trim()
    if (!name) throw new Error('name is required')
    if (!body.sourcePath.trim()) throw new Error('sourcePath is required')
    if (this.store.findByName(name)) {
      throw new Error(`plugin name already exists: ${name}`)
    }
    if (name === '内置工具') throw new Error('reserved plugin name')

    const source = body.sourcePath.trim()
    if (!existsSync(source)) throw new Error(`source path not found: ${source}`)
    if (!statSync(source).isDirectory()) throw new Error(`source is not a directory: ${source}`)

    const root = getPluginInstallRoot()
    const installPath = join(root, name)
    // 删除已存在目标（幂等），再整体复制
    if (existsSync(installPath)) rmSync(installPath, { recursive: true, force: true })
    cpSync(source, installPath, { recursive: true })

    // 收集 skills/ 子目录元数据
    const skillsDir = join(installPath, 'skills')
    const skills: NonNullable<SkillHubConfig['skills']> = []
    if (existsSync(skillsDir)) {
      for (const e of readdirSync(skillsDir)) {
        if (e.startsWith('_') || e.startsWith('.')) continue // 忽略 _archived 等
        const p = join(skillsDir, e)
        if (!statSync(p).isDirectory()) continue
        const meta = readSkillFrontmatter(join(p, 'SKILL.md'))
        skills.push({ name: e, path: join('skills', e), description: meta?.description })
      }
    }

    // 检测 plugin manifest（.claude-plugin/plugin.json 或 plugin.json / plugins.json）→ 归类 plugin
    const manifest = readPluginManifest(installPath)
    const kind: PluginKind = manifest ? 'plugin' : 'skill'
    const displayName = manifest?.name?.trim() || name
    const displayDesc =
      manifest?.description?.trim() || body.description || `skill 宿主目录（${source}）`

    const now = new Date().toISOString()
    const id = randomUUID()
    const config: SkillHubConfig = {
      path: installPath,
      host: 'claude',
      root: source,
      installPath,
      skills,
    }
    const stored: StoredPluginHubEntry = {
      id,
      kind,
      name: displayName,
      description: displayDesc,
      config,
      installedAt: now,
      updatedAt: now,
    }
    this.store.upsert(stored)
    const inspected = inspectStoredPlugin(stored)
    this.runtime.set(stored.id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
    emitPluginsUpdated('install')
    log.info(
      { id, name: displayName, kind, source, installPath, skillCount: skills.length },
      'skill host dir installed',
    )
    return this.toHubEntry(stored)
  }

  resolveRef(ref: string, version?: string): ResolvePluginRefResult {
    return resolvePluginRef(ref, version)
  }

  async searchRef(q: string, limit?: number): Promise<SearchPluginRefResult> {
    const query = q.trim()
    if (!query) throw new Error('q is required')
    const hits = await searchNpmPackages(query, limit)
    log.info({ query, count: hits.length }, 'plugin hub npm search')
    return { query, hits }
  }

  async installFromRef(body: InstallPluginRefRequest): Promise<PluginHubEntry> {
    const resolved = resolvePluginRef(body.ref, body.version)
    const name = body.name?.trim() || resolved.suggestedName
    if (this.store.findByName(name)) {
      throw new Error(`plugin name already exists: ${name}`)
    }
    // 预生成 id，先本地安装 npm 包，再按目录结构自动分类（skill / mcp / plugin）
    const id = randomUUID()
    const description =
      body.description ??
      `从 npm 本地安装：${resolved.packageName}${resolved.version ? `@${resolved.version}` : ''}`
    const mcpConfig = mergeMcpEnv(resolved.mcpConfig, body.env)
    // mcp 走原安装；非 mcp 的 skill/plugin 先装包看结构
    if (mcpConfig.installSource === 'npm' && mcpConfig.packageRef) {
      const installed = await installNpmPackage({
        entryId: id,
        packageName: mcpConfig.packageRef,
        version: mcpConfig.version,
      })
      const classified = classifyPackage(installed.installPath)
      if (classified.kind === 'skill') {
        // 装成 skill：登记目录 + 绑定多 md
        return this.install({
          kind: 'skill',
          name,
          description,
          config: {
            path: installed.installPath,
            files: classified.skillFiles,
          } as SkillHubConfig,
        })
      }
      if (classified.kind === 'plugin') {
        return this.install({
          kind: 'plugin',
          name,
          description,
          config: {
            packageRef: mcpConfig.packageRef,
            version: mcpConfig.version,
            source: 'npm',
          } as PluginPackageConfig,
        })
      }
      // mcp：沿用原安装
      return this.install({
        kind: 'mcp',
        name,
        description,
        config: {
          ...mcpConfig,
          installPath: installed.installPath,
          resolvedVersion: installed.resolvedVersion,
          command: installed.command,
          args: installed.args,
        },
      })
    }
    // 非 npm 来源（如手动）维持 mcp
    return this.install({
      kind: 'mcp',
      name,
      description,
      config: mcpConfig,
    })
  }

  async agentInstall(body: AgentInstallPluginRequest): Promise<PluginHubEntry> {
    log.info(
      { ref: body.ref, requestedBy: body.requestedBy ?? 'agent' },
      'plugin hub agent install',
    )
    return this.installFromRef(body)
  }

  /**
   * 从 Claude (.mcp.json / mcpServers) 或 Codex ([mcp_servers.*]) 配置导入 stdio MCP。
   * HTTP/SSE 等写入 skipped；同名策略由 onExists 控制。
   */
  async importFromConfig(body: ImportPluginsRequest): Promise<ImportPluginsResult> {
    const { detectedSource, candidates } = parsePluginImportContent(
      body.content,
      body.source ?? 'auto',
    )
    const onExists = body.onExists ?? 'skip'
    const installed: PluginHubEntry[] = []
    const skipped: ImportPluginsResult['skipped'] = []
    const errors: ImportPluginsResult['errors'] = []

    for (const c of candidates) {
      if (!c.ok) {
        skipped.push({ name: c.name, reason: c.reason })
        continue
      }
      const existing = this.store.findByName(c.request.name)
      if (existing) {
        if (onExists === 'skip') {
          skipped.push({ name: c.request.name, reason: 'already installed' })
          continue
        }
        if (onExists === 'error') {
          errors.push({ name: c.request.name, message: 'plugin name already exists' })
          continue
        }
        try {
          await this.remove(existing.id)
        } catch (err) {
          errors.push({
            name: c.request.name,
            message: err instanceof Error ? err.message : String(err),
          })
          continue
        }
      }
      try {
        const entry = await this.install(c.request)
        installed.push(entry)
      } catch (err) {
        errors.push({
          name: c.request.name,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }

    log.info(
      {
        source: detectedSource,
        installed: installed.length,
        skipped: skipped.length,
        errors: errors.length,
      },
      'plugin hub import from config',
    )
    if (installed.length > 0 || skipped.length > 0 || errors.length > 0) {
      emitPluginsUpdated('import')
    }
    return { detectedSource, installed, skipped, errors }
  }

  async update(id: string, body: UpdatePluginRequest): Promise<PluginHubEntry> {
    if (id === BUILTIN_PLUGIN_ID) throw new Error('builtin plugin is readonly')
    const stored = this.store.findById(id)
    if (!stored) throw new Error(`plugin not found: ${id}`)
    if (body.name && body.name !== stored.name && this.store.findByName(body.name)) {
      throw new Error(`plugin name already exists: ${body.name}`)
    }
    if (body.config) this.assertConfig(stored.kind, body.config)

    let nextConfig = body.config ?? stored.config
    if (stored.kind === 'mcp' && body.config) {
      const prev = stored.config as McpHubConfig
      const next = body.config as McpHubConfig
      const versionChanged =
        next.version !== undefined && next.version !== prev.version && next.packageRef
      if (
        versionChanged ||
        (next.installSource === 'npm' && next.packageRef && !next.installPath)
      ) {
        const pkg = next.packageRef ?? prev.packageRef
        if (pkg) {
          await removeLocalInstall(prev.installPath)
          const installed = await installNpmPackage({
            entryId: id,
            packageName: pkg,
            version: next.version ?? prev.version,
          })
          nextConfig = {
            ...next,
            packageRef: pkg,
            installSource: 'npm',
            installPath: installed.installPath,
            resolvedVersion: installed.resolvedVersion,
            command: installed.command,
            args: installed.args,
            env: next.env ?? prev.env,
          }
        }
      }
    }

    const next: StoredPluginHubEntry = {
      ...stored,
      name: body.name ?? stored.name,
      description: body.description ?? stored.description,
      config: nextConfig,
      updatedAt: new Date().toISOString(),
    }
    this.store.upsert(next)

    if (this.isLoaded(id) && next.kind === 'mcp') {
      await this.disconnectMcp(id)
      await this.connectStoredMcp(next)
    }
    emitPluginsUpdated('update')
    return this.toHubEntry(next)
  }

  async remove(id: string): Promise<void> {
    if (id === BUILTIN_PLUGIN_ID) throw new Error('builtin plugin cannot be removed')
    if (id.startsWith('env:')) {
      throw new Error('env-configured MCP must be removed from MCP_SERVERS')
    }
    const stored = this.store.findById(id)
    if (!stored) throw new Error(`plugin not found: ${id}`)
    if (this.isLoaded(id)) {
      await this.deactivatePlugin(id)
    } else if (stored.kind === 'mcp') {
      await this.disconnectMcp(id)
    }
    if (stored.kind === 'mcp') {
      await removeLocalInstall((stored.config as McpHubConfig).installPath)
    }
    this.registry.unregisterByPluginId(id)
    this.runtime.delete(id)
    this.store.remove(id)
    delete this.slots.usage[id]
    this.persistSlots()
    emitPluginsUpdated('uninstall')
  }

  /** 重新检查全部已安装项；仅对当前已拉起的 MCP 进程重连。 */
  async reloadAll(): Promise<PluginHubEntry[]> {
    await this.withLifecycleLock(async () => {
      const installed = this.store.load()
      for (const stored of installed) {
        await this.reloadEntry(stored, this.isProcessLive(stored.id))
      }
      for (const [id, cfg] of this.envConfigs) {
        if (this.isProcessLive(id)) {
          await this.disconnectMcp(id)
          await this.connectEnvMcp(id, cfg)
        }
      }
      this.persistSlots()
      log.info(
        { count: installed.length, loaded: this.slots.queue.length },
        'plugin hub reload inspected',
      )
    })
    emitPluginsUpdated('reload_all')
    return this.list()
  }

  /** start=true 时拉起 MCP；否则只刷新元数据/检查。 */
  private async reloadEntry(stored: StoredPluginHubEntry, start: boolean): Promise<void> {
    if (stored.kind === 'mcp') {
      if (start || this.isProcessLive(stored.id)) {
        await this.deactivatePlugin(stored.id)
        await this.activatePlugin(stored.id)
        return
      }
      const inspected = inspectStoredPlugin(stored)
      this.runtime.set(stored.id, {
        status: inspected.ok ? 'installed' : 'error',
        statusMessage: inspected.message,
      })
      return
    }
    this.registry.unregisterByPluginId(stored.id)
    const inspected = inspectStoredPlugin(stored)
    this.runtime.set(stored.id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
    const refreshed = this.refreshNonMcpMeta(stored)
    if (refreshed) {
      this.store.upsert(refreshed)
    }
  }

  /** skill/plugin 重新读取元数据（SKILL.md frontmatter / package 描述），返回更新后的条目（无变化返回 undefined）。 */
  private refreshNonMcpMeta(stored: StoredPluginHubEntry): StoredPluginHubEntry | undefined {
    try {
      let nextName = stored.name
      let nextDesc = stored.description
      if (stored.kind === 'skill') {
        const c = stored.config as SkillHubConfig
        const meta = readSkillFrontmatter(c.path)
        if (meta) {
          if (meta.name) nextName = meta.name
          if (meta.description) nextDesc = meta.description
        }
      }
      if (nextName !== stored.name || (nextDesc ?? '') !== (stored.description ?? '')) {
        return {
          ...stored,
          name: nextName,
          description: nextDesc,
          updatedAt: new Date().toISOString(),
        }
      }
      return undefined
    } catch {
      return undefined
    }
  }

  async reloadOne(id: string): Promise<PluginHubEntry> {
    if (id === BUILTIN_PLUGIN_ID) return this.buildBuiltinEntry()
    if (id.startsWith('env:')) {
      const cfg = this.envConfigs.get(id)
      if (!cfg) throw new Error(`plugin not found: ${id}`)
      await this.disconnectMcp(id)
      await this.connectEnvMcp(id, cfg)
      emitPluginsUpdated(`reload_one:${id}`)
      const name = id.slice('env:'.length)
      const rt = this.runtime.get(id)
      return this.envOnlyEntry(id, name, rt ?? { status: 'error' })
    }
    const stored = this.store.findById(id)
    if (!stored) throw new Error(`plugin not found: ${id}`)
    await this.reloadEntry(stored, true)
    this.persistSlots()
    log.info({ pluginId: id, kind: stored.kind }, 'plugin hub reload one')
    emitPluginsUpdated(`reload_one:${id}`)
    return this.toHubEntry(this.store.findById(id) ?? stored)
  }

  async onModuleDestroy(): Promise<void> {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
    if (this.loadRetryTimer) {
      clearInterval(this.loadRetryTimer)
      this.loadRetryTimer = null
    }
    for (const [id, rt] of this.runtime) {
      if (rt.connection) {
        await rt.connection.close().catch(() => undefined)
        this.runtime.delete(id)
      }
    }
  }

  private async activatePlugin(id: string): Promise<void> {
    if (this.isProcessLive(id)) {
      this.touchRuntime(id)
      return
    }
    const stored = this.store.findById(id)
    if (!stored) return
    if (stored.kind !== 'mcp') {
      const inspected = inspectStoredPlugin(stored)
      this.runtime.set(id, {
        status: inspected.ok ? 'installed' : 'error',
        statusMessage: inspected.message,
      })
      return
    }
    await this.connectStoredMcp(stored)
    if (this.runtime.get(id)?.status === 'connected' && !this.slots.queue.includes(id)) {
      this.slots.queue.push(id)
    }
  }

  private async deactivatePlugin(id: string): Promise<void> {
    this.slots.queue = this.slots.queue.filter((x) => x !== id)
    const stored = this.store.findById(id)
    if (stored?.kind === 'mcp') {
      await this.disconnectMcp(id)
    } else {
      this.registry.unregisterByPluginId(id)
      this.runtime.set(id, { status: 'installed' })
    }
  }

  /** 需要重连：无 runtime、error、或已标记 connected 但连接对象丢失 */
  private needsReconnect(id: string): boolean {
    const stored = this.store.findById(id)
    if (stored && stored.kind !== 'mcp') return false
    const rt = this.runtime.get(id)
    if (!rt) return true
    if (rt.status === 'error') return true
    if (rt.status === 'connected' && !rt.connection) return true
    return false
  }

  private async withLifecycleLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.then(fn, fn)
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private persistSlots(): void {
    this.slotStore.save(this.slots)
  }

  private buildBuiltinEntry(): PluginHubEntry {
    const tools = this.registry.listByPluginId(BUILTIN_PLUGIN_ID)
    return {
      id: BUILTIN_PLUGIN_ID,
      kind: 'plugin',
      name: '内置工具',
      description:
        '系统预置（含 read_image / search_tools / load_tools / search_plugins / install/list/configure/reload/uninstall）；始终完整可用',
      config: { packageRef: '@waw/builtin-tools' },
      status: 'connected',
      toolCount: tools.length,
      tools,
      readonly: true,
      loaded: true,
      useCount: 0,
      installedAt: '1970-01-01T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    }
  }

  /** 内置 hook 插件（SyntaxGuard / LineCountGuard）：无工具、仅执行后钩子，只读展示。 */
  private buildHookEntries(): PluginHubEntry[] {
    const now = new Date().toISOString()
    const base = {
      config: { packageRef: '@waw/builtin-hooks' } as PluginHubConfig,
      status: 'connected' as const,
      statusMessage: '始终启用 · 仅问题注入模型上下文',
      toolCount: 0,
      tools: [],
      readonly: true,
      loaded: true,
      useCount: 0,
      installedAt: '1970-01-01T00:00:00.000Z',
      updatedAt: now,
    }
    return [
      {
        ...base,
        id: HOOK_SYNTAX_GUARD_ID,
        kind: 'hook',
        name: 'SyntaxGuard（语法自动检查）',
        description:
          '始终启用。编辑或创建代码文件后自动语法检查，并在聊天工具卡展示结果；仅发现语法错误时才把 callback 注入模型上下文。',
      },
      {
        ...base,
        id: HOOK_LINE_COUNT_GUARD_ID,
        kind: 'hook',
        name: 'LineCountGuard（行数守卫）',
        description:
          '始终启用。编辑或创建代码文件后统计行数，并在聊天工具卡展示；仅超过 1000 行时才把 callback 注入模型上下文。',
      },
    ]
  }

  private toHubEntry(stored: StoredPluginHubEntry): PluginHubEntry {
    const loaded = this.isLoaded(stored.id)
    const rt = this.runtime.get(stored.id)
    const liveTools = this.registry.listByPluginId(stored.id)
    const cached = readDiscoveredTools(stored.config)
    const tools =
      liveTools.length > 0
        ? liveTools
        : cached.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: { type: 'object' as const, properties: {} },
            source: 'mcp' as const,
            pluginId: stored.id,
            pluginName: stored.name,
          }))
    let status: PluginHubStatus
    if (loaded) {
      status = rt?.status ?? (stored.kind === 'mcp' ? 'error' : 'installed')
    } else {
      status = rt?.status === 'error' ? 'error' : 'installed'
    }
    return {
      id: stored.id,
      kind: stored.kind,
      name: stored.name,
      description: stored.description,
      config: stored.config,
      status,
      statusMessage: loaded
        ? (rt?.statusMessage ??
          (stored.kind === 'mcp' && !rt?.connection ? '进程未连接' : undefined))
        : (rt?.statusMessage ?? '未启用进程；search/load 后才会拉起'),
      toolCount: tools.length,
      tools,
      readonly: false,
      loaded,
      useCount: this.getUseCount(stored.id),
      installedAt: stored.installedAt,
      updatedAt: stored.updatedAt,
    }
  }

  private envOnlyEntry(id: string, name: string, rt: PluginHubRuntimeState): PluginHubEntry {
    const tools = this.registry.listByPluginId(id)
    return {
      id,
      kind: 'mcp',
      name,
      description: '来自 MCP_SERVERS 环境变量（只读；启动时只检查，load 后才拉起）',
      config: { command: '(env)', args: [] },
      status: rt.status,
      statusMessage: rt.statusMessage,
      toolCount: tools.length,
      tools,
      readonly: true,
      loaded: true,
      useCount: 0,
      installedAt: '1970-01-01T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    }
  }

  private async connectStoredMcp(stored: StoredPluginHubEntry): Promise<void> {
    let working = stored
    const cfg0 = stored.config as McpHubConfig
    if (cfg0.installSource === 'npm' && cfg0.packageRef) {
      try {
        const ensured = await ensureLocalInstallConfig(stored.id, cfg0)
        if (
          ensured.command !== cfg0.command ||
          ensured.installPath !== cfg0.installPath ||
          ensured.resolvedVersion !== cfg0.resolvedVersion ||
          JSON.stringify(ensured.args) !== JSON.stringify(cfg0.args)
        ) {
          working = {
            ...stored,
            config: ensured,
            updatedAt: new Date().toISOString(),
          }
          this.store.upsert(working)
        } else {
          working = { ...stored, config: ensured }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.runtime.set(stored.id, { status: 'error', statusMessage: msg })
        log.error({ pluginId: stored.id, err: msg }, 'plugin hub local install/restore failed')
        return
      }
    }

    const cfg = working.config as McpHubConfig
    const mcpCfg: McpServerConfig = {
      name: working.name,
      command: cfg.command,
      args: cfg.args,
      env: cfg.env,
    }
    try {
      this.registry.unregisterByPluginId(working.id)
      const conn = await connectMcpServer(this.registry, mcpCfg, working.id, log)
      const tools = this.registry.listByPluginId(working.id)
      const nextConfig = withDiscoveredTools(cfg, tools)
      this.store.upsert({
        ...working,
        config: nextConfig,
        updatedAt: new Date().toISOString(),
      })
      this.runtime.set(working.id, {
        status: 'connected',
        connection: conn,
        lastUsedAt: Date.now(),
        inFlight: 0,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.runtime.set(working.id, { status: 'error', statusMessage: msg })
      log.error({ pluginId: working.id, err: msg }, 'plugin hub mcp connect failed')
    }
  }

  private async connectEnvMcp(id: string, cfg: McpServerConfig): Promise<void> {
    this.envConfigs.set(id, cfg)
    try {
      const conn = await connectMcpServer(this.registry, cfg, id, log)
      const tools = this.registry.listByPluginId(id).map((t) => ({
        name: t.name,
        description: t.description,
      }))
      this.envToolIndex.set(id, tools)
      this.runtime.set(id, {
        status: 'connected',
        connection: conn,
        lastUsedAt: Date.now(),
        inFlight: 0,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.runtime.set(id, { status: 'error', statusMessage: msg })
    }
  }

  private async disconnectMcp(id: string): Promise<void> {
    const rt = this.runtime.get(id)
    if (rt?.connection) {
      await rt.connection.close().catch(() => undefined)
    }
    this.registry.unregisterByPluginId(id)
    this.runtime.delete(id)
  }

  private assertConfig(kind: PluginKind, config: PluginHubConfig): void {
    if (kind === 'mcp') {
      const c = config as McpHubConfig
      const npmPending =
        c.installSource === 'npm' &&
        Boolean(c.packageRef?.trim()) &&
        (!c.command?.trim() || c.command === LOCAL_INSTALL_PENDING_COMMAND)
      if (!npmPending && !c.command?.trim()) {
        throw new Error('MCP command is required')
      }
      return
    }
    if (kind === 'skill') {
      const c = config as SkillHubConfig
      if (!c.path?.trim()) throw new Error('skill path is required')
      return
    }
    const c = config as PluginPackageConfig
    if (!c.packageRef?.trim()) throw new Error('plugin packageRef is required')
  }
}
