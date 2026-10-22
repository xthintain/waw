// 会话级工具禁用：disable_tools 跨本会话后续 run 生效，直到 enable_tools。
// OCR 自动注入与 workspace::read_image 共用这份名单。
import { Injectable } from '@nestjs/common'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('session-tool-disables', 'tool', 'basic')

export const READ_IMAGE_TOOL_NAME = 'workspace::read_image'

const READ_IMAGE_ALIASES = new Set([
  READ_IMAGE_TOOL_NAME,
  'read_image',
  'workspace.read_image',
  'workspace-read-image',
])

@Injectable()
export class SessionToolDisableStore {
  private readonly bySession = new Map<string, Set<string>>()

  disable(sessionId: string, names: string[]): void {
    if (!sessionId || names.length === 0) return
    const set = this.bySession.get(sessionId) ?? new Set<string>()
    for (const n of names) set.add(n)
    this.bySession.set(sessionId, set)
    log.info({ sessionId, disabled: [...set] }, 'session tools disabled')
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
    return [...new Set(out)]
  }

  enableAll(sessionId: string): string[] {
    const set = this.bySession.get(sessionId)
    if (!set) return []
    const out = [...set]
    this.bySession.delete(sessionId)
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
}

export function isReadImageToolName(name: string): boolean {
  return READ_IMAGE_ALIASES.has(name.trim())
}
