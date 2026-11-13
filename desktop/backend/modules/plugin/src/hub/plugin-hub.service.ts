import { BUILTIN_PLUGIN_ID } from '@desktop/shared/tools/builtin-ids'
// PluginHubService：MCP / Skill / Plugin 聚合 Hub —— 安装目录 + 进程生命周期。
// 启动只检查不拉起；tool::load / 实际调用才启用 stdio；闲置 15 分钟关进程。
// 对模型广告面仍由 RunToolSurface + search_tools / load_tools 负责。
import { Injectable, Optional } from '@nestjs/common'
import type {
  AgentInstallPluginRequest,
  InstallPluginRefRequest,
  InstallPluginRequest,
  ImportPluginsRequest,
  ImportPluginsResult,
  InstallClawhubRequest,
  InstallGithubRequest,
  MarketSearchRequest,
  MarketSearchResult,
  McpHubConfig,
  PluginHubConfig,
  PluginHubEntry,
  PluginHubStatus,
  PluginKind,
  PluginPackageConfig,
  ResolveClawhubRefRequest,
  ResolveClawhubRefResult,
  ResolveGithubRefRequest,
  ResolveGithubRefResult,
  ResolvePluginRefResult,
  SearchPluginRefResult,
  SkillHubConfig,
  UpdatePluginRequest,
} from '@desktop/shared-types'
import type { McpServerConfig } from '../mcp/mcp-client'
import { McpConnection } from '../mcp/mcp-client'
import { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { PluginHubStore, type StoredPluginHubEntry } from './plugin-hub-store'
import { LOCAL_INSTALL_PENDING_COMMAND } from './plugin-ref-resolver'
import { installNpmPackage, removeLocalInstall } from './plugin-local-install'
import {
  bumpUsage,
  emptySlotState,
  PluginSlotStore,
  type PluginSlotState,
} from './plugin-load-slots'
import { emitPluginsUpdated } from './plugin-event-bus'
import {
  inspectCommand,
  inspectStoredPlugin,
  pluginIdleCheckMs,
  pluginIdleTtlMs,
  readDiscoveredTools,
  shouldIdleUnload,
} from './plugin-runtime-lifecycle'
import { PrismaService } from '@desktop/host/db/prisma.service'
import { log } from './plugin-hub-log'
import {
  onModuleDestroy,
  refreshNonMcpMeta,
  reloadAll,
  reloadEntry,
  reloadOne,
} from './plugin-hub-lifecycle'

import { searchMarket as runMarketSearch } from './market-search'
import { installGithub, resolveGithub } from './github-install'
import { installClawhub, resolveClawhub } from './clawhub-install'
import {
  agentInstall,
  discoverPlugins,
  importFromConfig,
  install,
  installFromRef,
  installHostDir,
  resolveRef,
  searchRef,
} from './plugin-hub-install'
import {
  buildBuiltinEntry,
  buildHookEntries,
  connectEnvMcp,
  connectStoredMcp,
  disconnectMcp,
  envOnlyEntry,
  toHubEntry,
} from './plugin-hub-entries'

/**
 * 读取宿主目录 plugin manifest（.claude-plugin/plugin.json / plugin.json / plugins.json）。
 * 命中则视为 plugin（聚合多个子 skill 为一本书）。
 */

export interface PluginHubRuntimeState {
  status: PluginHubStatus
  statusMessage?: string
  connection?: McpConnection
  lastUsedAt?: number
  inFlight?: number
}

export interface PluginDiscoveryHit {
  source: 'installed' | 'npm' | 'github' | 'clawhub'
  id?: string
  name: string
  kind?: PluginKind
  description?: string
  packageRef?: string
  /** npm 包名 / GitHub owner/repo / ClawHub owner/slug */
  installRef?: string
  repoUrl?: string
  /** 条目页（ClawHub） */
  url?: string
  stars?: number
  version?: string
  loaded?: boolean
  useCount?: number
  score?: number
}

@Injectable()
export class PluginHubService {
  readonly store: PluginHubStore
  readonly slotStore: PluginSlotStore
  readonly runtime = new Map<string, PluginHubRuntimeState>()
  slots: PluginSlotState
  private bootstrapped = false
  refreshTimer: ReturnType<typeof setInterval> | null = null
  loadRetryTimer: ReturnType<typeof setInterval> | null = null
  /** env MCP 配置缓存，供失败重连 */
  readonly envConfigs = new Map<string, McpServerConfig>()
  /** env MCP 最近一次列出的工具（配置本身不落盘 discoveredTools） */
  readonly envToolIndex = new Map<string, Array<{ name: string; description?: string }>>()
  /** 串行化槽位刷新 / 重连，避免并发 disconnect 留下幽灵态 */
  private lifecycleChain: Promise<void> = Promise.resolve()

  constructor(
    readonly registry: ToolRegistry,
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

  isProcessLive(id: string): boolean {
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

  /** 搜索已安装 + npm（source=github 时改为已安装 + GitHub 仓库）；可 loadId / loadRef 主动加载 */
  async discoverPlugins(opts: {
    q: string
    limit?: number
    loadId?: string
    loadRef?: string
    version?: string
    source?: 'auto' | 'npm' | 'github' | 'clawhub'
  }): Promise<{
    query: string
    hits: PluginDiscoveryHit[]
    loaded?: PluginHubEntry
    evicted?: string
    rateLimited?: boolean
  }> {
    return discoverPlugins(this, opts)
  }

  async install(body: InstallPluginRequest): Promise<PluginHubEntry> {
    return install(this, body)
  }

  async installHostDir(body: {
    name: string
    sourcePath: string
    description?: string
  }): Promise<PluginHubEntry> {
    return installHostDir(this, body)
  }

  async installFromRef(body: InstallPluginRefRequest): Promise<PluginHubEntry> {
    return installFromRef(this, body)
  }

  async agentInstall(body: AgentInstallPluginRequest): Promise<PluginHubEntry> {
    return agentInstall(this, body)
  }

  async importFromConfig(body: ImportPluginsRequest): Promise<ImportPluginsResult> {
    return importFromConfig(this, body)
  }

  resolveRef(ref: string, version?: string): ResolvePluginRefResult {
    return resolveRef(this, ref, version)
  }

  async searchRef(q: string, limit?: number): Promise<SearchPluginRefResult> {
    return searchRef(this, q, limit)
  }

  /** 市场聚合搜索：npm / GitHub / 官方 MCP Registry / ClawHub */
  async searchMarket(body: MarketSearchRequest): Promise<MarketSearchResult> {
    return runMarketSearch(body)
  }

  /** GitHub 书安装预览：仓库树、SKILL.md 候选、子目录。 */
  async resolveGithub(body: ResolveGithubRefRequest): Promise<ResolveGithubRefResult> {
    return resolveGithub(body)
  }

  /** GitHub tarball 安装：只接受 skill / plugin 书，纯 MCP 仓库引导走 npm。 */
  async installGithub(body: InstallGithubRequest): Promise<PluginHubEntry> {
    return installGithub(this, body)
  }

  /** ClawHub skill 预览：ZIP 文件清单 + SKILL.md 摘要 + 官方元数据。 */
  async resolveClawhub(body: ResolveClawhubRefRequest): Promise<ResolveClawhubRefResult> {
    return resolveClawhub(body)
  }

  /** ClawHub ZIP 安装：只接受含 SKILL.md 的 skill 包。 */
  async installClawhub(body: InstallClawhubRequest): Promise<PluginHubEntry> {
    return installClawhub(this, body)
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
    // MCP 的 npm 安装与 GitHub/webui 安装的 skill 书都落在 data/plugins/<id>，统一清理。
    await removeLocalInstall((stored.config as { installPath?: string }).installPath)
    this.registry.unregisterByPluginId(id)
    this.runtime.delete(id)
    this.store.remove(id)
    delete this.slots.usage[id]
    this.persistSlots()
    emitPluginsUpdated('uninstall')
  }

  /** 重新检查全部已安装项；仅对当前已拉起的 MCP 进程重连。 */
  async reloadAll(): Promise<PluginHubEntry[]> {
    return reloadAll(this)
  }

  async reloadEntry(stored: StoredPluginHubEntry, start: boolean): Promise<void> {
    return reloadEntry(this, stored, start)
  }

  refreshNonMcpMeta(stored: StoredPluginHubEntry): StoredPluginHubEntry | undefined {
    return refreshNonMcpMeta(this, stored)
  }

  async reloadOne(id: string): Promise<PluginHubEntry> {
    return reloadOne(this, id)
  }

  async onModuleDestroy(): Promise<void> {
    return onModuleDestroy(this)
  }

  async activatePlugin(id: string): Promise<void> {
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

  async deactivatePlugin(id: string): Promise<void> {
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

  async withLifecycleLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.then(fn, fn)
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  persistSlots(): void {
    this.slotStore.save(this.slots)
  }

  buildBuiltinEntry(): PluginHubEntry {
    return buildBuiltinEntry(this)
  }

  private buildHookEntries(): PluginHubEntry[] {
    return buildHookEntries(this)
  }

  toHubEntry(stored: StoredPluginHubEntry): PluginHubEntry {
    return toHubEntry(this, stored)
  }

  envOnlyEntry(id: string, name: string, rt: PluginHubRuntimeState): PluginHubEntry {
    return envOnlyEntry(this, id, name, rt)
  }

  private async connectStoredMcp(stored: StoredPluginHubEntry): Promise<void> {
    return connectStoredMcp(this, stored)
  }

  async connectEnvMcp(id: string, cfg: McpServerConfig): Promise<void> {
    return connectEnvMcp(this, id, cfg)
  }

  async disconnectMcp(id: string): Promise<void> {
    return disconnectMcp(this, id)
  }

  assertConfig(kind: PluginKind, config: PluginHubConfig): void {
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
