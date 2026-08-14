// 插件激活队列：记录已连接/已激活的 Hub 插件；usage 供扩展工具 brief 目录排序。
// 对模型可见性由 RunToolSurface（brief 目录 + search_tools / load_tools）决定，不再用数量上限裁剪。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface PluginSlotState {
  /** 当前已激活队列（顺序：先激活在前） */
  queue: string[]
  /** 使用次数（工具调用累计） */
  usage: Record<string, number>
  updatedAt: string
}

/** @deprecated 已废弃：进程层全连已安装插件，不再用数量上限 */
export function getMaxLoadedPlugins(): number {
  return Number.POSITIVE_INFINITY
}

export function emptySlotState(): PluginSlotState {
  return { queue: [], usage: {}, updatedAt: new Date().toISOString() }
}

export class PluginSlotStore {
  constructor(private readonly filePath: string) {}

  load(): PluginSlotState {
    if (!existsSync(this.filePath)) return emptySlotState()
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PluginSlotState>
      return {
        queue: Array.isArray(raw.queue) ? raw.queue.filter((x) => typeof x === 'string') : [],
        usage:
          raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage)
            ? Object.fromEntries(Object.entries(raw.usage).map(([k, v]) => [k, Number(v) || 0]))
            : {},
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      }
    } catch {
      return emptySlotState()
    }
  }

  save(state: PluginSlotState): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const payload: PluginSlotState = {
      queue: state.queue,
      usage: state.usage,
      updatedAt: new Date().toISOString(),
    }
    writeFileSync(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }
}

/**
 * 启动/刷新时选择要激活的集合：默认全部已安装（无数量上限）。
 * 仍按 usage 排序，便于稳定队列顺序。
 */
export function selectDefaultLoadedIds(
  installedIds: string[],
  usage: Record<string, number>,
  previousQueue: string[],
  _max?: number,
): string[] {
  const prevIndex = new Map(previousQueue.map((id, i) => [id, i]))
  return [...installedIds].sort((a, b) => {
    const ua = usage[a] ?? 0
    const ub = usage[b] ?? 0
    if (ub !== ua) return ub - ua
    const ia = prevIndex.has(a) ? prevIndex.get(a)! : Number.MAX_SAFE_INTEGER
    const ib = prevIndex.has(b) ? prevIndex.get(b)! : Number.MAX_SAFE_INTEGER
    if (ia !== ib) return ia - ib
    return a.localeCompare(b)
  })
}

export function bumpUsage(usage: Record<string, number>, pluginId: string): Record<string, number> {
  return { ...usage, [pluginId]: (usage[pluginId] ?? 0) + 1 }
}
