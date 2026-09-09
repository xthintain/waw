// PluginHubStore：插件 Hub 安装记录（TUI 文件模式 fork）。
// 复制自 agent-service@8cce5c34 business/plugin-hub/plugin-hub-store.ts（fork）。
// 剪除面：
//   1) Prisma 双后端：Prisma/PrismaService import、rowToEntry、usePrisma 字段、
//      migrateFromFileIfNeeded、writeAllPrisma、persist 的 Prisma 分支、writeChain 队列
//      —— TUI 无 DB，恒文件模式（~/.waw/tui/plugins.json）。
//   2) 日志：rootLogger → TUI layerLogger 推导类型（TUI 不直接依赖 pino，经 logging/index.js）。
// 保留：{ entries: [...] } 文件格式、loadFile/saveFile/ensureCache/load/findById/findByName/
// upsert/remove 原样逻辑；ready() 恒 loadFile；persist() 恒 saveFile（同步写穿）。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PluginHubConfig, PluginKind } from '@waw/shared-types'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('plugin-hub-store', 'plugin', 'basic')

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

export class PluginHubStore {
  private cache: StoredPluginHubEntry[] | null = null

  constructor(private readonly filePath: string) {}

  async ready(): Promise<void> {
    this.cache = this.loadFile()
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
      this.cache = this.loadFile()
    }
    return this.cache
  }

  private persist(entries: StoredPluginHubEntry[]): void {
    this.cache = entries
    this.saveFile(entries)
  }

  private loadFile(): StoredPluginHubEntry[] {
    if (!existsSync(this.filePath)) return []
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as StoreFile
      return Array.isArray(parsed.entries) ? [...parsed.entries] : []
    } catch {
      log.warn(
        { path: this.filePath, layer: 'plugin', event: 'plugin_hub_store.corrupt_file' },
        'plugin hub store file invalid; falling back to empty entries',
      )
      return []
    }
  }

  private saveFile(entries: StoredPluginHubEntry[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify({ entries }, null, 2)}\n`, 'utf8')
  }
}
