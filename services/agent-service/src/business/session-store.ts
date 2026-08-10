// 会话存储：骨架阶段内存实现（Map），生产替换为 Redis。
// 单一职责：按 userId 创建/列举/获取会话；不含 agent 逻辑。
export interface SessionRecord {
  id: string
  userId: string
  title: string
  createdAt: string
}

export interface SessionStore {
  create(userId: string, title?: string): SessionRecord
  list(userId: string): SessionRecord[]
  get(userId: string, sessionId: string): SessionRecord | undefined
}

export class InMemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>()

  create(userId: string, title = '新会话'): SessionRecord {
    const id = `s${this.sessions.size + 1}-${Date.now().toString(36)}`
    const rec: SessionRecord = { id, userId, title, createdAt: new Date().toISOString() }
    this.sessions.set(id, rec)
    return rec
  }

  list(userId: string): SessionRecord[] {
    return [...this.sessions.values()].filter((s) => s.userId === userId)
  }

  get(userId: string, sessionId: string): SessionRecord | undefined {
    const rec = this.sessions.get(sessionId)
    return rec && rec.userId === userId ? rec : undefined
  }
}
