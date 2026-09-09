// 插件激活队列：TUI 恒文件模式（~/.waw/tui/plugin-slots.json，无 DB 双后端）。
// 复制自 agent-service@8cce5c34 business/plugin-hub/plugin-load-slots.ts（fork）。
// 剪除面：
//   1) Prisma：PrismaService/Prisma import、usePrisma 字段、writePrisma、
//      migrateFromFileIfNeeded、writeChain —— TUI 无 DB，恒文件读写。
//   2) 日志：rootLogger → 移除（文件模式无成功日志；loadFile 损坏直接回退空态）。
// 保留：PluginSlotState 形状（queue/usage/updatedAt）、load/save/ready、getMaxLoadedPlugins/
// emptySlotState/selectDefaultLoadedIds/bumpUsage 原样逻辑。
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

function normalizeState(raw: Partial<PluginSlotState> | null | undefined): PluginSlotState {
  if (!raw) return emptySlotState()
  return {
    queue: Array.isArray(raw.queue) ? raw.queue.filter((x) => typeof x === 'string') : [],
    usage:
      raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage)
        ? Object.fromEntries(Object.entries(raw.usage).map(([k, v]) => [k, Number(v) || 0]))
        : {},
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  }
}

export class PluginSlotStore {
  private cache: PluginSlotState | null = null

  constructor(private readonly filePath: string) {}

  async ready(): Promise<void> {
    this.cache = this.loadFile()
  }

  load(): PluginSlotState {
    return structuredClone(this.ensureCache())
  }

  save(state: PluginSlotState): void {
    const payload: PluginSlotState = {
      queue: state.queue,
      usage: state.usage,
      updatedAt: new Date().toISOString(),
    }
    this.cache = payload
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }

  private ensureCache(): PluginSlotState {
    if (!this.cache) {
      this.cache = this.loadFile()
    }
    return this.cache
  }

  private loadFile(): PluginSlotState {
    if (!existsSync(this.filePath)) return emptySlotState()
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PluginSlotState>
      return normalizeState(raw)
    } catch {
      return emptySlotState()
    }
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
