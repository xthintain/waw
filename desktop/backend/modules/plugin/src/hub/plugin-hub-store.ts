// PluginHubStore：插件 Hub 安装记录。Postgres（有库）；测试可走 PLUGIN_HUB_STORE_PATH 文件。
// 本地 npm 安装目录仍在 data/plugins（产物）；此处只存元数据。
// 有库时：ready() 预热后同步读写内存，异步写穿 DB。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PluginHubConfig, PluginKind } from '@desktop/shared-types'
import type { Prisma } from '@desktop/host/generated/prisma-agent-client'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'plugin-hub-store' })

export interface StoredPluginHubEntry {
  id: string
  kind: PluginKind
  name: string
  description?: string
  config: PluginHubConfig
  installedAt: string
  updatedAt: string
}

interface StoreFile {
  entries: StoredPluginHubEntry[]
}

function rowToEntry(row: {
  id: string
  kind: string
  name: string
  description: string | null
  config: Prisma.JsonValue
  installedAt: Date
  updatedAt: Date
}): StoredPluginHubEntry {
  return {
    id: row.id,
    kind: row.kind as PluginKind,
    name: row.name,
    description: row.description ?? undefined,
    config: row.config as unknown as PluginHubConfig,
    installedAt: row.installedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export class PluginHubStore {
  private cache: StoredPluginHubEntry[] | null = null
  private writeChain: Promise<void> = Promise.resolve()
  private readonly usePrisma: boolean

  constructor(
    private readonly filePath: string,
    private readonly prisma?: PrismaService,
  ) {
    this.usePrisma = Boolean(prisma) && !process.env.PLUGIN_HUB_STORE_PATH
  }

  async ready(): Promise<void> {
    if (!this.usePrisma || !this.prisma) {
      this.cache = this.loadFile()
      return
    }
    await this.migrateFromFileIfNeeded()
    const rows = await this.prisma.wawPluginHubEntry.findMany({ orderBy: { installedAt: 'asc' } })
    this.cache = rows.map(rowToEntry)
  }

  load(): StoredPluginHubEntry[] {
    return structuredClone(this.ensureCache())
  }

  findById(id: string): StoredPluginHubEntry | undefined {
    return this.ensureCache().find((e) => e.id === id)
  }

  findByName(name: string): StoredPluginHubEntry | undefined {
    return this.ensureCache().find((e) => e.name === name)
  }

  upsert(entry: StoredPluginHubEntry): StoredPluginHubEntry {
    const entries = this.ensureCache()
    const idx = entries.findIndex((e) => e.id === entry.id)
    if (idx >= 0) entries[idx] = entry
    else entries.push(entry)
    this.persist(entries)
    return entry
  }

  remove(id: string): boolean {
    const entries = this.ensureCache()
    const next = entries.filter((e) => e.id !== id)
    if (next.length === entries.length) return false
    this.persist(next)
    return true
  }

  private ensureCache(): StoredPluginHubEntry[] {
    if (!this.cache) {
      if (this.usePrisma) {
        log.warn('PluginHubStore used before ready(); returning empty until hydrate')
        this.cache = []
      } else {
        this.cache = this.loadFile()
      }
    }
    return this.cache
  }

  private persist(entries: StoredPluginHubEntry[]): void {
    this.cache = entries
    if (this.usePrisma && this.prisma) {
      const snapshot = structuredClone(entries)
      this.writeChain = this.writeChain
        .then(() => this.writeAllPrisma(snapshot))
        .catch((err) => {
          log.warn({ err: err instanceof Error ? err.message : String(err) }, 'persist failed')
        })
      return
    }
    this.saveFile(entries)
  }

  private async writeAllPrisma(entries: StoredPluginHubEntry[]): Promise<void> {
    if (!this.prisma) return
    const existing = await this.prisma.wawPluginHubEntry.findMany({ select: { id: true } })
    const keep = new Set(entries.map((e) => e.id))
    for (const row of existing) {
      if (!keep.has(row.id)) {
        await this.prisma.wawPluginHubEntry.delete({ where: { id: row.id } })
      }
    }
    for (const e of entries) {
      await this.prisma.wawPluginHubEntry.upsert({
        where: { id: e.id },
        create: {
          id: e.id,
          kind: e.kind,
          name: e.name,
          description: e.description,
          config: e.config as unknown as Prisma.InputJsonValue,
          installedAt: new Date(e.installedAt),
          updatedAt: new Date(e.updatedAt),
        },
        update: {
          kind: e.kind,
          name: e.name,
          description: e.description,
          config: e.config as unknown as Prisma.InputJsonValue,
          updatedAt: new Date(e.updatedAt),
        },
      })
    }
  }

  private async migrateFromFileIfNeeded(): Promise<void> {
    if (!this.prisma) return
    const count = await this.prisma.wawPluginHubEntry.count()
    if (count > 0) return
    const legacy = this.loadFile()
    if (legacy.length === 0) return
    for (const e of legacy) {
      await this.prisma.wawPluginHubEntry.create({
        data: {
          id: e.id,
          kind: e.kind,
          name: e.name,
          description: e.description,
          config: e.config as unknown as Prisma.InputJsonValue,
          installedAt: new Date(e.installedAt),
          updatedAt: new Date(e.updatedAt),
        },
      })
    }
    log.info({ count: legacy.length }, 'migrated plugin-hub.json → postgres')
  }

  private loadFile(): StoredPluginHubEntry[] {
    if (!existsSync(this.filePath)) return []
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as StoreFile
      return Array.isArray(parsed.entries) ? [...parsed.entries] : []
    } catch {
      return []
    }
  }

  private saveFile(entries: StoredPluginHubEntry[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify({ entries }, null, 2)}\n`, 'utf8')
  }
}
