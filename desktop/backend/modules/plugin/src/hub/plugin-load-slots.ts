// 插件激活队列：Postgres（有库）；测试可走 PLUGIN_SLOT_STORE_PATH 文件。
// 有库时：ready() 预热后同步读写内存，异步写穿 DB。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Prisma } from '@desktop/host/generated/prisma-agent-client'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'plugin-slot-store' })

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
  private writeChain: Promise<void> = Promise.resolve()
  private readonly usePrisma: boolean
  private readonly settingsId = 'global'

  constructor(
    private readonly filePath: string,
    private readonly prisma?: PrismaService,
  ) {
    this.usePrisma = Boolean(prisma) && !process.env.PLUGIN_SLOT_STORE_PATH
  }

  async ready(): Promise<void> {
    if (!this.usePrisma || !this.prisma) {
      this.cache = this.loadFile()
      return
    }
    await this.migrateFromFileIfNeeded()
    const row = await this.prisma.wawPluginSlotSettings.findUnique({
      where: { id: this.settingsId },
    })
    this.cache = row
      ? normalizeState({
          queue: row.queue as string[],
          usage: row.usage as Record<string, number>,
          updatedAt: row.updatedAt.toISOString(),
        })
      : emptySlotState()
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
    if (this.usePrisma && this.prisma) {
      const snapshot = structuredClone(payload)
      this.writeChain = this.writeChain
        .then(() => this.writePrisma(snapshot))
        .catch((err) => {
          log.warn({ err: err instanceof Error ? err.message : String(err) }, 'persist failed')
        })
      return
    }
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }

  private ensureCache(): PluginSlotState {
    if (!this.cache) {
      if (this.usePrisma) {
        log.warn('PluginSlotStore used before ready(); returning empty until hydrate')
        this.cache = emptySlotState()
      } else {
        this.cache = this.loadFile()
      }
    }
    return this.cache
  }

  private async writePrisma(state: PluginSlotState): Promise<void> {
    if (!this.prisma) return
    await this.prisma.wawPluginSlotSettings.upsert({
      where: { id: this.settingsId },
      create: {
        id: this.settingsId,
        queue: state.queue as unknown as Prisma.InputJsonValue,
        usage: state.usage as unknown as Prisma.InputJsonValue,
      },
      update: {
        queue: state.queue as unknown as Prisma.InputJsonValue,
        usage: state.usage as unknown as Prisma.InputJsonValue,
      },
    })
  }

  private async migrateFromFileIfNeeded(): Promise<void> {
    if (!this.prisma) return
    const existing = await this.prisma.wawPluginSlotSettings.findUnique({
      where: { id: this.settingsId },
    })
    if (existing) return
    const legacy = this.loadFile()
    if (legacy.queue.length === 0 && Object.keys(legacy.usage).length === 0) return
    await this.prisma.wawPluginSlotSettings.create({
      data: {
        id: this.settingsId,
        queue: legacy.queue as unknown as Prisma.InputJsonValue,
        usage: legacy.usage as unknown as Prisma.InputJsonValue,
      },
    })
    log.info({ queue: legacy.queue.length }, 'migrated plugin-slots.json → postgres')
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
