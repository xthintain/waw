// 会话级工具禁用：disable_tools 跨本会话后续 run 生效，直到 enable_tools。
// OCR 自动注入与 workspace::read_image 共用这份名单；禁用 read_image = 关掉 OCR，改走聊天模型原生读图。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Injectable } from '@nestjs/common'
import { layerLogger } from '../../../shared/logger'

const log = layerLogger('session-tool-disables', 'tool', 'basic')

export const READ_IMAGE_TOOL_NAME = 'workspace::read_image'

const READ_IMAGE_ALIASES = new Set([
  READ_IMAGE_TOOL_NAME,
  'read_image',
  'workspace.read_image',
  'workspace-read-image',
])

function persistPath(): string | null {
  if (process.env.VITEST) return null
  const raw = (process.env.SESSION_TOOL_DISABLES_PATH ?? '').trim()
  if (raw === '0' || raw === 'off') return null
  return raw || join(process.cwd(), 'data', 'session-tool-disables.json')
}

@Injectable()
export class SessionToolDisableStore {
  private readonly bySession = new Map<string, Set<string>>()
  private readonly filePath = persistPath()

  constructor() {
    this.loadFromDisk()
  }

  disable(sessionId: string, names: string[]): void {
    if (!sessionId || names.length === 0) return
    const set = this.bySession.get(sessionId) ?? new Set<string>()
    for (const n of names) set.add(n)
    this.bySession.set(sessionId, set)
    log.info({ sessionId, disabled: [...set] }, 'session tools disabled')
    this.saveToDisk()
  }

  enable(sessionId: string, names: string[]): string[] {
    const set = this.bySession.get(sessionId)
    if (!set) return []
    const out: string[] = []
    for (const n of names) {
      if (set.delete(n)) out.push(n)
      if (READ_IMAGE_ALIASES.has(n)) {
        for (const alias of READ_IMAGE_ALIASES) {
          if (set.delete(alias)) out.push(alias)
        }
      }
    }
    if (set.size === 0) this.bySession.delete(sessionId)
    this.saveToDisk()
    return [...new Set(out)]
  }

  enableAll(sessionId: string): string[] {
    const set = this.bySession.get(sessionId)
    if (!set) return []
    const out = [...set]
    this.bySession.delete(sessionId)
    this.saveToDisk()
    return out
  }

  list(sessionId: string): string[] {
    return [...(this.bySession.get(sessionId) ?? [])].sort()
  }

  isDisabled(sessionId: string, name: string): boolean {
    const set = this.bySession.get(sessionId)
    if (!set) return false
    if (set.has(name)) return true
    if (READ_IMAGE_ALIASES.has(name)) {
      return [...set].some((n) => READ_IMAGE_ALIASES.has(n))
    }
    return false
  }

  isReadImageDisabled(sessionId: string | undefined): boolean {
    if (!sessionId) return false
    return [...READ_IMAGE_ALIASES].some((n) => this.isDisabled(sessionId, n))
  }

  private loadFromDisk(): void {
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      for (const [sessionId, names] of Object.entries(raw as Record<string, unknown>)) {
        if (!Array.isArray(names)) continue
        const set = new Set<string>()
        for (const n of names) {
          if (typeof n === 'string' && n.trim()) set.add(n.trim())
        }
        if (set.size) this.bySession.set(sessionId, set)
      }
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'session tool disables load failed',
      )
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const obj: Record<string, string[]> = {}
      for (const [sessionId, set] of this.bySession) obj[sessionId] = [...set].sort()
      writeFileSync(this.filePath, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 })
    } catch (err) {
      log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'session tool disables save failed',
      )
    }
  }
}

export function isReadImageToolName(name: string): boolean {
  return READ_IMAGE_ALIASES.has(name.trim())
}
