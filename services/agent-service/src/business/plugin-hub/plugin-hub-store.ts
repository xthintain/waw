// PluginHubStore：插件 Hub 持久化（JSON 文件）。只管安装记录与配置，不含运行时状态。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PluginHubConfig, PluginKind } from '@waw/shared-types'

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
  constructor(private readonly filePath: string) {}

  load(): StoredPluginHubEntry[] {
    if (!existsSync(this.filePath)) {
      return []
    }
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as StoreFile
      return Array.isArray(parsed.entries) ? parsed.entries : []
    } catch {
      return []
    }
  }

  save(entries: StoredPluginHubEntry[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const payload: StoreFile = { entries }
    writeFileSync(this.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }

  findById(id: string): StoredPluginHubEntry | undefined {
    return this.load().find((e) => e.id === id)
  }

  findByName(name: string): StoredPluginHubEntry | undefined {
    return this.load().find((e) => e.name === name)
  }

  upsert(entry: StoredPluginHubEntry): StoredPluginHubEntry {
    const entries = this.load()
    const idx = entries.findIndex((e) => e.id === entry.id)
    if (idx >= 0) entries[idx] = entry
    else entries.push(entry)
    this.save(entries)
    return entry
  }

  remove(id: string): boolean {
    const entries = this.load()
    const next = entries.filter((e) => e.id !== id)
    if (next.length === entries.length) return false
    this.save(next)
    return true
  }
}
