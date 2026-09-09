// PluginHubService（TUI 剪裁版）：MCP stdio 插件 Hub —— 本地目录安装 + 配置导入 + 进程生命周期。
// 启动只检查不拉起；tool::load / 实际调用才启用 stdio；闲置超时惰性回收（无定时器）。
// 对模型广告面仍由 RunToolSurface + tool::search / tool::load 负责。
// 复制自 agent-service@8cce5c34 business/plugin-hub/plugin-hub.service.ts（fork）。
// 剪除面（剪裁铁律）：
//   1) NestJS：@Injectable/@Optional/PrismaService import 与 DI 构造（改注入 store + opts）。
//   2) 安装面：install(npm)/installFromRef/agentInstall/searchRef/discoverPlugins 删除——TUI v1 只保留
//      installLocalDir（cpSync 本地目录）与 importFromConfig（claude/codex 配置导入）。
//      Task 10 按计划补回 update/remove/reloadOne/reloadAll（TUI 剪裁：无 npm 版本重装分支、
//      无 skill frontmatter 刷新；remove 仅删 installDir 内的本地安装目录，importFromConfig
//      replace 分支改走 remove 复用同一套卸载级联）。
//   3) code-guard-hooks：HOOK_* 常量、buildHookEntries（SyntaxGuard/LineCountGuard）删除。
//   4) plugin-event-bus：emitPluginsUpdated(load/unload/install/import) → log.info 打点。
//   5) npm：plugin-local-install / npm-search / classify-package / skill-meta（readSkillFrontmatter）
//      import 全部删除；connectStoredMcp 的 ensureLocalInstallConfig 分支删除。
//   6) 定时器：startIdleReaper / startPeriodicLoadRetry 删除（TUI v1 无 scheduler，闲置回收走
//      ensurePluginLive 前的惰性 reapIdleLocked + 显式 reapIdle()）。
//   7) skill/plugin（非 mcp）kind：数据可存入 store；load/ensurePluginLive 时抛"TUI v1 不支持"。
//   8) 日志：rootLogger → TUI layerLogger（opts.log 注入，用法与 executor.ts 相同）。
// 保留：runtime 状态机 / slot queue + usage / env MCP 兼容 / withLifecycleLock / retryFailedLoads /
//       reapIdle / list/get/isLoaded/ensureToolAvailable/ensurePluginLive/loadPlugin/unloadPlugin/
//       recordToolUse/noteExternalCallStart/End/listCachedBriefs/bootstrap/dispose 原逻辑。
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  ImportPluginsRequest,
  ImportPluginsResult,
  McpHubConfig,
  PluginHubConfig,
  PluginHubEntry,
  PluginHubStatus,
  PluginKind,
  UpdatePluginRequest,
} from '@waw/shared-types'
import type { McpConnection, McpServerConfig } from '../mcp/mcp-client.js'
import { connectMcpServer } from '../mcp/register-mcp.js'
import type { ToolRegistry } from '../tools/registry.js'
import { BUILTIN_PLUGIN_ID } from '../tools/builtin-ids.js'
import { PluginHubStore, type StoredPluginHubEntry } from './plugin-hub-store.js'
import { isPathInside, readMcpJsonConfig, readPluginManifest } from './plugin-local-source.js'
import { LOCAL_INSTALL_PENDING_COMMAND } from './plugin-ref-resolver.js'
import {
  buildBuiltinEntry as mapBuiltinEntry,
  envOnlyEntry as mapEnvOnlyEntry,
  toHubEntry as mapStoredEntry,
} from './plugin-hub-entries.js'
import {
  bumpUsage,
  emptySlotState,
  getMaxLoadedPlugins,
  PluginSlotStore,
  type PluginSlotState,
} from './plugin-load-slots.js'
import { parsePluginImportContent } from './import/parse-plugin-import.js'
import {
  inspectCommand,
  inspectStoredPlugin,
  pluginIdleTtlMs,
  readDiscoveredTools,
  shouldIdleUnload,
  withDiscoveredTools,
} from './plugin-runtime-lifecycle.js'
import { layerLogger } from '../../logging/index.js'

/** pino Logger（TUI 不直接依赖 pino，从 layerLogger 推导） */
type Logger = ReturnType<typeof layerLogger>

export interface PluginHubRuntimeState {
  status: PluginHubStatus
  statusMessage?: string
  connection?: McpConnection
  lastUsedAt?: number
  inFlight?: number
}

export type PluginHubConnectFn = (
  registry: ToolRegistry,
  cfg: McpServerConfig,
  pluginId: string,
  log: Logger,
) => Promise<McpConnection>

export interface PluginHubOptions {
  /** 本地目录安装的落盘根（如 ~/.waw/tui/plugins） */
  installDir: string
  log: Logger
  /** 测试注入：默认 connectMcpServer（StdioClientTransport 拉起） */
  connectFn?: PluginHubConnectFn
}

export class PluginHubService {
  private readonly registry: ToolRegistry
  private readonly store: PluginHubStore
  private readonly slotStore: PluginSlotStore
  private readonly runtime = new Map<string, PluginHubRuntimeState>()
  private slots: PluginSlotState
  private bootstrapped = false
  private readonly connectFn: PluginHubConnectFn
  private readonly installDir: string
  private readonly log: Logger
  /** env MCP 配置缓存，供失败重连 */
  private readonly envConfigs = new Map<string, McpServerConfig>()
  /** env MCP 最近一次列出的工具（配置本身不落盘 discoveredTools） */
  private readonly envToolIndex = new Map<string, Array<{ name: string; description?: string }>>()
  /** 串行化槽位刷新 / 重连，避免并发 disconnect 留下幽灵态 */
  private lifecycleChain: Promise<void> = Promise.resolve()

  constructor(registry: ToolRegistry, store: PluginHubStore, opts: PluginHubOptions) {
    this.registry = registry
    this.store = store
    this.installDir = opts.installDir
    this.log = opts.log
    this.connectFn = opts.connectFn ?? connectMcpServer
    this.slotStore = new PluginSlotStore(join(dirname(opts.installDir), 'plugin-slots.json'))
    this.slots = emptySlotState()
  }

  /** 启动：检查已安装/env 配置，不拉起外部进程（TUI v1 不启动定时器）。 */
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
    this.log.info({ envMcpServers: envMcpServers.length }, 'plugin hub bootstrapped')
  }

  private async inspectCatalog(reason: string): Promise<void> {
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
      this.log.info({ reason, installed: this.store.load().length }, 'plugin catalog inspected')
    })
  }

  list(): PluginHubEntry[] {
    const entries: PluginHubEntry[] = [this.buildBuiltinEntry()]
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

  /** executor 按需加载门：工具名未注册（或进程未起）时先拉起，找不到插件直接抛错。 */
  async ensureToolAvailable(toolName: string): Promise<void> {
    const pluginId = this.findPluginIdForToolName(toolName)
    if (!pluginId) throw new Error(`plugin for tool not found: ${toolName}`)
    if (pluginId === BUILTIN_PLUGIN_ID) return
    await this.ensurePluginLive(pluginId)
  }

  async ensurePluginLive(id: string): Promise<void> {
    if (id === BUILTIN_PLUGIN_ID) return
    await this.withLifecycleLock(async () => {
      // 惰性回收：拉起前先关掉闲置超时进程（TUI v1 无定时器）
      await this.reapIdleLocked()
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
      const stored = this.store.findById(id)
      if (stored && stored.kind !== 'mcp') {
        throw new Error(
          stored.kind === 'skill'
            ? 'TUI v1 不支持 skill 插件'
            : 'TUI v1 不支持 plugin 插件（仅支持 MCP stdio）',
        )
      }
      if (stored?.kind === 'mcp' && !this.isProcessLive(id)) {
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
   * 启用外部插件进程（MCP stdio）。skill/plugin 无进程，ensurePluginLive 抛"TUI v1 不支持"。
   */
  async loadPlugin(id: string): Promise<{ entry: PluginHubEntry; evicted?: string }> {
    if (id === BUILTIN_PLUGIN_ID) {
      return { entry: this.buildBuiltinEntry() }
    }
    await this.ensurePluginLive(id)
    this.log.info({ pluginId: id, event: 'plugin.load' }, 'plugin loaded')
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
    this.log.info({ pluginId: id, event: 'plugin.unload' }, 'plugin unloaded')
  }

  /** 安装本地目录（cpSync 到 installDir/<name>），解析 .mcp.json / plugin.json 元数据。 */
  async installLocalDir(dir: string, opts?: { name?: string }): Promise<PluginHubEntry> {
    const source = dir.trim()
    if (!source) throw new Error('dir is required')
    if (!existsSync(source)) throw new Error(`source path not found: ${source}`)
    if (!statSync(source).isDirectory()) throw new Error(`source is not a directory: ${source}`)

    const name = (opts?.name?.trim() || basename(source)).trim()
    // name 用作 dest 目录名：拒绝 . / .. / 分隔符，防 dest 越出 installDir
    if (!name || name === '.' || name === '..' || basename(name) !== name) {
      throw new Error('invalid plugin name')
    }
    if (this.store.findByName(name)) {
      throw new Error(`plugin name already exists: ${name}`)
    }

    // 幂等：先删已存在目标再整体复制
    const dest = join(this.installDir, name)
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
    // 目标目录落在源目录树内时（如测试把 installDir 放源目录子层），Node cpSync 会拒绝
    // 「复制到自身子目录」；此时先经 os.tmpdir 中转再拷入，避免读写同树。
    if (isPathInside(source, dest)) {
      const stage = join(tmpdir(), `wah-hub-stage-${randomUUID()}`)
      try {
        cpSync(source, stage, { recursive: true })
        cpSync(stage, dest, { recursive: true })
      } finally {
        if (existsSync(stage)) rmSync(stage, { recursive: true, force: true })
      }
    } else {
      cpSync(source, dest, { recursive: true })
    }

    const manifest = readPluginManifest(dest)
    const mcpCfg = readMcpJsonConfig(dest)
    const hasSkills = existsSync(join(dest, 'skills')) || existsSync(join(dest, 'SKILL.md'))
    let kind: PluginKind
    let config: PluginHubConfig
    if (mcpCfg) {
      kind = 'mcp'
      config = { ...mcpCfg, installSource: 'manual', installPath: dest }
    } else if (manifest) {
      kind = 'plugin'
      config = { packageRef: dest, source: 'local' }
    } else if (hasSkills) {
      kind = 'skill'
      config = { path: dest, host: 'local', installPath: dest }
    } else {
      // 无元数据目录按 mcp 登记（command 占位；./.mcp.json 缺失时 load 前需补配置）
      kind = 'mcp'
      config = {
        command: LOCAL_INSTALL_PENDING_COMMAND,
        args: [],
        env: {},
        installSource: 'manual',
        installPath: dest,
      }
    }

    const now = new Date().toISOString()
    const id = randomUUID()
    const stored: StoredPluginHubEntry = {
      id,
      kind,
      name,
      description:
        manifest?.description ?? (kind === 'mcp' ? `本地 MCP 目录（${source}）` : undefined),
      config,
      installedAt: now,
      updatedAt: now,
    }
    this.store.upsert(stored)
    const inspected = inspectStoredPlugin(stored)
    this.runtime.set(id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
    this.log.info(
      { id, name, kind, source, installPath: dest, event: 'plugin.install_local' },
      'plugin dir installed',
    )
    return this.toHubEntry(this.store.findById(id) ?? stored)
  }

  /**
   * 从 Claude (.mcp.json / mcpServers) 或 Codex ([mcp_servers.*]) 配置导入 stdio MCP。
   * TUI 候选为扁平形状（TopLevel command/args/env，Task 6 定稿），显式补 installSource:'manual'；
   * HTTP/SSE 等写入 skipped；同名策略由 onExists 控制；空 command 记入 errors。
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
      const command = (c.command ?? '').trim()
      if (!command) {
        errors.push({ name: c.name, message: 'MCP command is empty' })
        continue
      }
      const existing = this.store.findByName(c.name)
      if (existing) {
        if (onExists === 'skip') {
          skipped.push({ name: c.name, reason: 'already installed' })
          continue
        }
        if (onExists === 'error') {
          errors.push({ name: c.name, message: 'plugin name already exists' })
          continue
        }
        // replace：先卸载（remove 级联：关进程/摘工具/清元数据/删安装目录）再重装
        try {
          await this.remove(existing.id)
        } catch (err) {
          errors.push({
            name: c.name,
            message: err instanceof Error ? err.message : String(err),
          })
          continue
        }
      }
      try {
        const now = new Date().toISOString()
        const id = randomUUID()
        const config: McpHubConfig = {
          command,
          args: c.args ?? [],
          env: c.env ?? {},
          installSource: 'manual',
        }
        const stored: StoredPluginHubEntry = {
          id,
          kind: 'mcp',
          name: c.name,
          description: c.description,
          config,
          installedAt: now,
          updatedAt: now,
        }
        this.store.upsert(stored)
        const inspected = inspectStoredPlugin(stored)
        this.runtime.set(id, {
          status: inspected.ok ? 'installed' : 'error',
          statusMessage: inspected.message,
        })
        installed.push(this.toHubEntry(this.store.findById(id) ?? stored))
      } catch (err) {
        errors.push({
          name: c.name,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }

    this.log.info(
      {
        source: detectedSource,
        installed: installed.length,
        skipped: skipped.length,
        errors: errors.length,
        event: 'plugin.import_from_config',
      },
      'plugin hub import from config',
    )
    return { detectedSource, installed, skipped, errors }
  }

  /**
   * 更新已安装插件元数据/配置（Task 10，web update 的 TUI 剪裁）。
   * 剪裁：无 npm version 变更重装分支（TUI v1 不装 npm）、无 assertConfig（无 installFromRef 面）；
   * 已加载的 mcp 插件改配置后断开重连（connectStoredMcp 会用新 config 拉起）。
   */
  async update(id: string, body: UpdatePluginRequest): Promise<PluginHubEntry> {
    if (id === BUILTIN_PLUGIN_ID) throw new Error('builtin plugin is readonly')
    const stored = this.store.findById(id)
    if (!stored) throw new Error(`plugin not found: ${id}`)
    if (body.name && body.name !== stored.name && this.store.findByName(body.name)) {
      throw new Error(`plugin name already exists: ${body.name}`)
    }
    const next: StoredPluginHubEntry = {
      ...stored,
      name: body.name ?? stored.name,
      description: body.description ?? stored.description,
      config: body.config ?? stored.config,
      updatedAt: new Date().toISOString(),
    }
    this.store.upsert(next)
    if (this.isLoaded(id) && next.kind === 'mcp') {
      await this.disconnectMcp(id)
      await this.connectStoredMcp(next)
    }
    this.log.info({ pluginId: id, event: 'plugin.update' }, 'plugin updated')
    return this.toHubEntry(this.store.findById(id) ?? next)
  }

  /**
   * 卸载插件（Task 10）：断连/关进程 → 摘工具 → 清 store/runtime/usage → 删本地安装目录。
   * 内置/env 只读拒绝；importFromConfig replace 分支复用同一级联（web 同）。
   */
  async remove(id: string): Promise<void> {
    if (id === BUILTIN_PLUGIN_ID) throw new Error('builtin plugin cannot be removed')
    if (id.startsWith('env:')) {
      throw new Error('env-configured MCP must be removed from MCP_SERVERS')
    }
    const stored = this.store.findById(id)
    if (!stored) throw new Error(`plugin not found: ${id}`)
    await this.retireEntry(id)
    // 本地目录安装（installLocalDir）产物一并删除；仅限 installDir 内且 ≠ 根，防误删任意路径
    // （isPathInside 对 rel==='' 放行——installPath 恰为 installDir 时不得删整个安装根）。
    const installPath = (stored.config as McpHubConfig)?.installPath?.trim()
    if (
      installPath &&
      resolve(installPath) !== resolve(this.installDir) &&
      isPathInside(this.installDir, installPath) &&
      existsSync(installPath)
    ) {
      rmSync(installPath, { recursive: true, force: true })
    }
    this.log.info({ pluginId: id, name: stored.name, event: 'plugin.remove' }, 'plugin removed')
  }

  /** 卸载级联：关进程/断连 → 摘工具 → 清 runtime/store/usage（remove 与 import replace 共用）。 */
  private async retireEntry(id: string): Promise<void> {
    if (this.isLoaded(id)) {
      await this.deactivatePlugin(id)
    } else {
      const stored = this.store.findById(id)
      if (stored?.kind === 'mcp') {
        await this.disconnectMcp(id)
      }
    }
    this.registry.unregisterByPluginId(id)
    this.runtime.delete(id)
    // error 态条目可能仍在重试队列；卸载即出队（防御性，web 未清但无实际危害）
    this.slots.queue = this.slots.queue.filter((q) => q !== id)
    this.store.remove(id)
    delete this.slots.usage[id]
    this.persistSlots()
  }

  /** 重新检查全部已安装项；仅对当前已拉起的 MCP 进程重连（Task 10）。 */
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
      this.log.info(
        { count: installed.length, loaded: this.slots.queue.length },
        'plugin hub reload inspected',
      )
    })
    return this.list()
  }

  /**
   * 重载单个插件（Task 10）：已加载/传入即是拉起（start=true 语义，web 同）；
   * env MCP 断连重连；builtin 直接返回内置条目。
   */
  async reloadOne(id: string): Promise<PluginHubEntry> {
    if (id === BUILTIN_PLUGIN_ID) return this.buildBuiltinEntry()
    if (id.startsWith('env:')) {
      const cfg = this.envConfigs.get(id)
      if (!cfg) throw new Error(`plugin not found: ${id}`)
      await this.disconnectMcp(id)
      await this.connectEnvMcp(id, cfg)
      const name = id.slice('env:'.length)
      const rt = this.runtime.get(id)
      return this.envOnlyEntry(id, name, rt ?? { status: 'error' })
    }
    const stored = this.store.findById(id)
    if (!stored) throw new Error(`plugin not found: ${id}`)
    await this.reloadEntry(stored, true)
    this.persistSlots()
    this.log.info({ pluginId: id, kind: stored.kind }, 'plugin hub reload one')
    return this.toHubEntry(this.store.findById(id) ?? stored)
  }

  /** start=true 时拉起 MCP；否则只刷新检查（TUI 无 skill frontmatter 刷新分支）。 */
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
          this.log.warn(
            { pluginId: id, err: err instanceof Error ? err.message : String(err) },
            'plugin load retry failed',
          )
        }
      }

      if (targets.length > 0) {
        this.log.info(
          { retried: targets.length, recovered: recovered.length, ids: targets },
          'plugin load retry tick',
        )
      }
      return { retried: targets, recovered }
    })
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
      this.log.info({ pluginId: id, idleMs }, 'plugin idle unload')
      await this.deactivatePlugin(id)
      closed.push(id)
    }
    for (const [id, rt] of [...this.runtime]) {
      if (!id.startsWith('env:') || !rt.connection) continue
      if (!shouldIdleUnload(rt.lastUsedAt, rt.inFlight ?? 0, now, idleMs)) continue
      this.log.info({ pluginId: id, idleMs }, 'env mcp idle unload')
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

  /** 退出：关闭全部 stdio 连接。 */
  async dispose(): Promise<void> {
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
      // TUI v1：非 MCP 插件仅存元数据，不提供进程运行时（load 时由 ensurePluginLive 抛错）
      this.runtime.set(id, {
        status: 'installed',
        statusMessage: 'TUI v1 仅支持 MCP stdio 插件',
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

  /** 映射段（buildBuiltinEntry/toHubEntry/envOnlyEntry）已拆至 plugin-hub-entries.ts（纯读、可测）。 */
  private buildBuiltinEntry(): PluginHubEntry {
    return mapBuiltinEntry(this.registry)
  }

  private toHubEntry(stored: StoredPluginHubEntry): PluginHubEntry {
    return mapStoredEntry(stored, {
      registry: this.registry,
      runtime: this.runtime,
      isLoaded: (id) => this.isLoaded(id),
      getUseCount: (id) => this.getUseCount(id),
    })
  }

  private envOnlyEntry(id: string, name: string, rt: PluginHubRuntimeState): PluginHubEntry {
    return mapEnvOnlyEntry(id, name, rt, this.registry)
  }

  private async connectStoredMcp(stored: StoredPluginHubEntry): Promise<void> {
    const cfg = stored.config as McpHubConfig
    const mcpCfg: McpServerConfig = {
      name: stored.name,
      command: cfg.command,
      args: cfg.args,
      env: cfg.env,
    }
    try {
      this.registry.unregisterByPluginId(stored.id)
      const conn = await this.connectFn(this.registry, mcpCfg, stored.id, this.log)
      const tools = this.registry.listByPluginId(stored.id)
      const nextConfig = withDiscoveredTools(
        cfg,
        tools.map((t) => ({ name: t.name, description: t.description })),
      )
      this.store.upsert({
        ...stored,
        config: nextConfig,
        updatedAt: new Date().toISOString(),
      })
      this.runtime.set(stored.id, {
        status: 'connected',
        connection: conn,
        lastUsedAt: Date.now(),
        inFlight: 0,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.runtime.set(stored.id, { status: 'error', statusMessage: msg })
      this.log.error({ pluginId: stored.id, err: msg }, 'plugin hub mcp connect failed')
    }
  }

  private async connectEnvMcp(id: string, cfg: McpServerConfig): Promise<void> {
    this.envConfigs.set(id, cfg)
    try {
      const conn = await this.connectFn(this.registry, cfg, id, this.log)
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

  /** 状态栏插件电平：loaded 槽位占用（queue）与上限 */
  loadSummary(): { loaded: number; max: number } {
    return { loaded: this.slots.queue.length, max: getMaxLoadedPlugins() }
  }
}
