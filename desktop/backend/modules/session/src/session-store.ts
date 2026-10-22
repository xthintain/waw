// 会话存储：PostgreSQL（生产）/ 内存（单测）。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('session-store', 'db', 'basic')

export interface SessionRecord {
  id: string
  userId: string
  title: string
  createdAt: string
  updatedAt: string
  archived: boolean
  activeModelId?: string
  reasoningEffort?: import('@desktop/shared-types').LlmReasoningEffort
  gitBranch?: string
  gitRemote?: string
  boundWorkflowTemplateId?: string
  remoteTargetId?: string
  workspaceId?: string
}

export type SessionMetaPatch = Partial<
  Pick<SessionRecord, 'activeModelId' | 'reasoningEffort' | 'gitBranch' | 'gitRemote'>
> & {
  boundWorkflowTemplateId?: string | null
  remoteTargetId?: string | null
  workspaceId?: string | null
}

export interface SessionStore {
  create(userId: string, title?: string, opts?: { workspaceId?: string }): Promise<SessionRecord>
  list(userId: string, opts?: { includeArchived?: boolean }): Promise<SessionRecord[]>
  get(userId: string, sessionId: string): Promise<SessionRecord | undefined>
  touch(userId: string, sessionId: string): Promise<void>
  rename(userId: string, sessionId: string, title: string): Promise<void>
  archive(userId: string, sessionId: string): Promise<SessionRecord | undefined>
  unarchive(userId: string, sessionId: string): Promise<SessionRecord | undefined>
  delete(userId: string, sessionId: string): Promise<boolean>
  clearActive(userId: string): Promise<string[]>
  updateSessionMeta?(
    userId: string,
    sessionId: string,
    patch: SessionMetaPatch,
  ): Promise<SessionRecord | undefined>
}

export class InMemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>()

  async create(
    userId: string,
    title = '新会话',
    opts?: { workspaceId?: string },
  ): Promise<SessionRecord> {
    const now = new Date().toISOString()
    const id = `s${this.sessions.size + 1}-${Date.now().toString(36)}`
    const rec: SessionRecord = {
      id,
      userId,
      title,
      createdAt: now,
      updatedAt: now,
      archived: false,
      ...(opts?.workspaceId ? { workspaceId: opts.workspaceId } : {}),
    }
    this.sessions.set(id, rec)
    log.debug({ userId, sessionId: id, workspaceId: opts?.workspaceId }, 'session created')
    return rec
  }

  /**
   * 以调用方指定的 id 幂等注册/取回会话。区别于 create():create() 自生成 id 且忽略入参
   * sessionId,而嵌入 vscode 场景需要把宿主(vscode)传入的稳定 `chat.toString()` sessionId
   * 落库,否则 workflow::run/fill_run/session::set_title 的 `get(userId, sessionId)` 永远查不到。
   * 作为 InMemorySessionStore 扩展方法使用(不改 SessionStore 接口,避免波及 Prisma 实现)。
   */
  async getOrCreate(userId: string, id: string, title = '新会话'): Promise<SessionRecord> {
    const existed = this.sessions.get(id)
    if (existed && existed.userId === userId) return existed
    const now = new Date().toISOString()
    const rec: SessionRecord = {
      id,
      userId,
      title,
      createdAt: now,
      updatedAt: now,
      archived: false,
    }
    this.sessions.set(id, rec)
    log.debug({ userId, sessionId: id }, 'session getOrCreate')
    return rec
  }

  async list(userId: string, opts?: { includeArchived?: boolean }): Promise<SessionRecord[]> {
    const recs = [...this.sessions.values()]
      .filter((s) => s.userId === userId)
      .filter((s) => (opts?.includeArchived ? true : !s.archived))
      .sort((a, b) => {
        const byTime = b.createdAt.localeCompare(a.createdAt)
        return byTime !== 0 ? byTime : b.id.localeCompare(a.id)
      })
    log.debug({ userId, count: recs.length }, 'session list')
    return recs
  }

  async get(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const rec = this.sessions.get(sessionId)
    const found = rec && rec.userId === userId ? rec : undefined
    log.debug({ userId, sessionId, found: Boolean(found) }, 'session get')
    return found
  }

  async touch(userId: string, sessionId: string): Promise<void> {
    const rec = await this.get(userId, sessionId)
    if (rec) {
      rec.updatedAt = new Date().toISOString()
      log.debug({ userId, sessionId }, 'session touched')
    }
  }

  async rename(userId: string, sessionId: string, title: string): Promise<void> {
    const rec = await this.get(userId, sessionId)
    if (rec) {
      rec.title = title
      rec.updatedAt = new Date().toISOString()
      log.debug({ userId, sessionId, titleLen: title.length }, 'session renamed')
    }
  }

  async archive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return undefined
    rec.archived = true
    rec.updatedAt = new Date().toISOString()
    log.debug({ userId, sessionId }, 'session archived')
    return rec
  }

  async unarchive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return undefined
    rec.archived = false
    rec.updatedAt = new Date().toISOString()
    log.debug({ userId, sessionId }, 'session unarchived')
    return rec
  }

  async delete(userId: string, sessionId: string): Promise<boolean> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return false
    this.sessions.delete(sessionId)
    log.debug({ userId, sessionId }, 'session deleted')
    return true
  }

  async clearActive(userId: string): Promise<string[]> {
    const ids: string[] = []
    for (const [id, rec] of this.sessions) {
      if (rec.userId === userId && !rec.archived) {
        this.sessions.delete(id)
        ids.push(id)
      }
    }
    log.debug({ userId, count: ids.length }, 'active sessions cleared')
    return ids
  }

  async updateSessionMeta(
    userId: string,
    sessionId: string,
    patch: SessionMetaPatch,
  ): Promise<SessionRecord | undefined> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return undefined
    if (patch.activeModelId !== undefined) rec.activeModelId = patch.activeModelId
    if (patch.reasoningEffort !== undefined) rec.reasoningEffort = patch.reasoningEffort
    if (patch.gitBranch !== undefined) rec.gitBranch = patch.gitBranch
    if (patch.gitRemote !== undefined) rec.gitRemote = patch.gitRemote
    if (patch.boundWorkflowTemplateId !== undefined) {
      rec.boundWorkflowTemplateId = patch.boundWorkflowTemplateId || undefined
    }
    if (patch.remoteTargetId !== undefined) {
      rec.remoteTargetId = patch.remoteTargetId || undefined
    }
    if (patch.workspaceId !== undefined) {
      rec.workspaceId = patch.workspaceId || undefined
    }
    rec.updatedAt = new Date().toISOString()
    log.debug({ userId, sessionId }, 'session meta updated')
    return rec
  }
}
