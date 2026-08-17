// 会话存储：PostgreSQL（生产）/ 内存（单测）。
export interface SessionRecord {
  id: string
  userId: string
  title: string
  createdAt: string
  updatedAt: string
  archived: boolean
  activeModelId?: string
  reasoningEffort?: import('@waw/shared-types').LlmReasoningEffort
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
    return rec
  }

  async list(userId: string, opts?: { includeArchived?: boolean }): Promise<SessionRecord[]> {
    return [...this.sessions.values()]
      .filter((s) => s.userId === userId)
      .filter((s) => (opts?.includeArchived ? true : !s.archived))
      .sort((a, b) => {
        const byTime = b.createdAt.localeCompare(a.createdAt)
        return byTime !== 0 ? byTime : b.id.localeCompare(a.id)
      })
  }

  async get(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const rec = this.sessions.get(sessionId)
    return rec && rec.userId === userId ? rec : undefined
  }

  async touch(userId: string, sessionId: string): Promise<void> {
    const rec = await this.get(userId, sessionId)
    if (rec) {
      rec.updatedAt = new Date().toISOString()
    }
  }

  async rename(userId: string, sessionId: string, title: string): Promise<void> {
    const rec = await this.get(userId, sessionId)
    if (rec) {
      rec.title = title
      rec.updatedAt = new Date().toISOString()
    }
  }

  async archive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return undefined
    rec.archived = true
    rec.updatedAt = new Date().toISOString()
    return rec
  }

  async unarchive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return undefined
    rec.archived = false
    rec.updatedAt = new Date().toISOString()
    return rec
  }

  async delete(userId: string, sessionId: string): Promise<boolean> {
    const rec = await this.get(userId, sessionId)
    if (!rec) return false
    this.sessions.delete(sessionId)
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
    return rec
  }
}
