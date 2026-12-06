import { BUILTIN_PLUGIN_ID } from '../tools/surface/builtin-ids'
import { log } from './plugin-hub-log'
import { emitPluginsUpdated } from './plugin-event-bus'
import { inspectStoredPlugin } from './plugin-runtime-lifecycle'
import { readSkillFrontmatter } from './skill-meta'
import type { SkillHubConfig } from '@waw/shared-types'
// 插件 Hub 的生命周期：批量/单个重载、元数据刷新与销毁清理。
import type { PluginHubEntry } from '@waw/shared-types'
import type { StoredPluginHubEntry } from './plugin-hub-store'
import type { PluginHubHost as PluginHubService } from './plugin-hub-types'

export async function reloadAll(svc: PluginHubService): Promise<PluginHubEntry[]> {
  await svc.withLifecycleLock(async () => {
    const installed = svc.store.load()
    for (const stored of installed) {
      await svc.reloadEntry(stored, svc.isProcessLive(stored.id))
    }
    for (const [id, cfg] of svc.envConfigs) {
      if (svc.isProcessLive(id)) {
        await svc.disconnectMcp(id)
        await svc.connectEnvMcp(id, cfg)
      }
    }
    svc.persistSlots()
    log.info(
      { count: installed.length, loaded: svc.slots.queue.length },
      'plugin hub reload inspected',
    )
  })
  emitPluginsUpdated('reload_all')
  return svc.list()
}

/** start=true 时拉起 MCP；否则只刷新元数据/检查。 */
export async function reloadEntry(
  svc: PluginHubService,
  stored: StoredPluginHubEntry,
  start: boolean,
): Promise<void> {
  if (stored.kind === 'mcp') {
    if (start || svc.isProcessLive(stored.id)) {
      await svc.deactivatePlugin(stored.id)
      await svc.activatePlugin(stored.id)
      return
    }
    const inspected = inspectStoredPlugin(stored)
    svc.runtime.set(stored.id, {
      status: inspected.ok ? 'installed' : 'error',
      statusMessage: inspected.message,
    })
    return
  }
  svc.registry.unregisterByPluginId(stored.id)
  const inspected = inspectStoredPlugin(stored)
  svc.runtime.set(stored.id, {
    status: inspected.ok ? 'installed' : 'error',
    statusMessage: inspected.message,
  })
  const refreshed = svc.refreshNonMcpMeta(stored)
  if (refreshed) {
    svc.store.upsert(refreshed)
  }
}

/** skill/plugin 重新读取元数据（SKILL.md frontmatter / package 描述），返回更新后的条目（无变化返回 undefined）。 */
export function refreshNonMcpMeta(
  _svc: PluginHubService,
  stored: StoredPluginHubEntry,
): StoredPluginHubEntry | undefined {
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

export async function reloadOne(svc: PluginHubService, id: string): Promise<PluginHubEntry> {
  if (id === BUILTIN_PLUGIN_ID) return svc.buildBuiltinEntry()
  if (id.startsWith('env:')) {
    const cfg = svc.envConfigs.get(id)
    if (!cfg) throw new Error(`plugin not found: ${id}`)
    await svc.disconnectMcp(id)
    await svc.connectEnvMcp(id, cfg)
    emitPluginsUpdated(`reload_one:${id}`)
    const name = id.slice('env:'.length)
    const rt = svc.runtime.get(id)
    return svc.envOnlyEntry(id, name, rt ?? { status: 'error' })
  }
  const stored = svc.store.findById(id)
  if (!stored) throw new Error(`plugin not found: ${id}`)
  await svc.reloadEntry(stored, true)
  svc.persistSlots()
  log.info({ pluginId: id, kind: stored.kind }, 'plugin hub reload one')
  emitPluginsUpdated(`reload_one:${id}`)
  return svc.toHubEntry(svc.store.findById(id) ?? stored)
}

export async function onModuleDestroy(svc: PluginHubService): Promise<void> {
  if (svc.refreshTimer) {
    clearInterval(svc.refreshTimer)
    svc.refreshTimer = null
  }
  if (svc.loadRetryTimer) {
    clearInterval(svc.loadRetryTimer)
    svc.loadRetryTimer = null
  }
  for (const [id, rt] of svc.runtime) {
    if (rt.connection) {
      await rt.connection.close().catch(() => undefined)
      svc.runtime.delete(id)
    }
  }
}
