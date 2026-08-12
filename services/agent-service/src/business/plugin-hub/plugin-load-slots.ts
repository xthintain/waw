// 插件发现槽位：最多 40 个对模型可见/已加载；按使用频率挤出；同频挤队列末尾。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULT_MAX_LOADED_PLUGINS = 40

export interface PluginSlotState {
  /** 当前已加载队列（顺序：先加载在前，后加载在后） */
  queue: string[]
  /** 使用次数（工具调用累计） */
  usage: Record<string, number>
  updatedAt: string
}

export function getMaxLoadedPlugins(): number {
  const n = Number(process.env.PLUGIN_MAX_LOADED ?? DEFAULT_MAX_LOADED_PLUGINS)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_MAX_LOADED_PLUGINS
  return Math.floor(n)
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
 * 同使用频率中，按队列顺序挤出最后一个（最低频；同频取队列末尾）。
 */
export function pickEvictionId(queue: string[], usage: Record<string, number>): string | undefined {
  if (queue.length === 0) return undefined
  let min = Infinity
  for (const id of queue) {
    const u = usage[id] ?? 0
    if (u < min) min = u
  }
  let last: string | undefined
  for (const id of queue) {
    if ((usage[id] ?? 0) === min) last = id
  }
  return last
}

/**
 * 启动时按使用频率选择默认加载集：频率高优先；同频保留上一轮队列中更靠前的。
 */
export function selectDefaultLoadedIds(
  installedIds: string[],
  usage: Record<string, number>,
  previousQueue: string[],
  max: number,
): string[] {
  const prevIndex = new Map(previousQueue.map((id, i) => [id, i]))
  const sorted = [...installedIds].sort((a, b) => {
    const ua = usage[a] ?? 0
    const ub = usage[b] ?? 0
    if (ub !== ua) return ub - ua
    const ia = prevIndex.has(a) ? prevIndex.get(a)! : Number.MAX_SAFE_INTEGER
    const ib = prevIndex.has(b) ? prevIndex.get(b)! : Number.MAX_SAFE_INTEGER
    if (ia !== ib) return ia - ib
    return a.localeCompare(b)
  })
  return sorted.slice(0, Math.max(0, max))
}

export function bumpUsage(usage: Record<string, number>, pluginId: string): Record<string, number> {
  return { ...usage, [pluginId]: (usage[pluginId] ?? 0) + 1 }
}
