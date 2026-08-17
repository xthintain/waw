import { randomUUID } from 'node:crypto'
import type { LlmReasoningEffort } from '@waw/shared-types'
import type { PrismaService } from '../../db/prisma.service'
import type { GitInfoService } from '../git/git-info.service'
import type { SessionMetaPatch, SessionRecord, SessionStore } from '../session-store'

function newSessionId(): string {
  return `s${randomUUID().replace(/-/g, '').slice(0, 10)}`
}

function toRecord(row: {
  id: string
  userId: string
  title: string
  archived: boolean
  activeModelId: string | null
  reasoningEffort: string | null
  gitBranch: string | null
  gitRemote: string | null
  boundWorkflowTemplateId: string | null
  remoteTargetId: string | null
  workspaceId: string | null
  createdAt: Date
  updatedAt: Date
}): SessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    archived: row.archived,
    activeModelId: row.activeModelId ?? undefined,
    reasoningEffort: (row.reasoningEffort as LlmReasoningEffort | null) ?? undefined,
    gitBranch: row.gitBranch ?? undefined,
    gitRemote: row.gitRemote ?? undefined,
    boundWorkflowTemplateId: row.boundWorkflowTemplateId ?? undefined,
    remoteTargetId: row.remoteTargetId ?? undefined,
    workspaceId: row.workspaceId ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export class PrismaSessionStore implements SessionStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gitInfo?: GitInfoService,
  ) {}

  async create(
    userId: string,
    title = '新会话',
    opts?: { workspaceId?: string },
  ): Promise<SessionRecord> {
    const git = this.gitInfo?.readWorkspaceGit() ?? {}
    const id = newSessionId()
    const row = await this.prisma.wawSession.create({
      data: {
        id,
        userId,
        title,
        gitBranch: git.branch,
        gitRemote: git.remote,
        ...(opts?.workspaceId ? { workspaceId: opts.workspaceId } : {}),
      },
    })
    return toRecord(row)
  }

  async list(userId: string, opts?: { includeArchived?: boolean }): Promise<SessionRecord[]> {
    const rows = await this.prisma.wawSession.findMany({
      where: {
        userId,
        ...(opts?.includeArchived ? {} : { archived: false }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    return rows.map(toRecord)
  }

  async get(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.wawSession.findFirst({
      where: { id: sessionId, userId },
    })
    return row ? toRecord(row) : undefined
  }

  async touch(userId: string, sessionId: string): Promise<void> {
    await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { updatedAt: new Date() },
    })
  }

  async rename(userId: string, sessionId: string, title: string): Promise<void> {
    await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { title, updatedAt: new Date() },
    })
  }

  async archive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { archived: true, updatedAt: new Date() },
    })
    if (row.count === 0) return undefined
    return this.get(userId, sessionId)
  }

  async unarchive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { archived: false, updatedAt: new Date() },
    })
    if (row.count === 0) return undefined
    return this.get(userId, sessionId)
  }

  async delete(userId: string, sessionId: string): Promise<boolean> {
    const row = await this.prisma.wawSession.deleteMany({
      where: { id: sessionId, userId },
    })
    return row.count > 0
  }

  async clearActive(userId: string): Promise<string[]> {
    const rows = await this.prisma.wawSession.findMany({
      where: { userId, archived: false },
      select: { id: true },
    })
    const ids = rows.map((r) => r.id)
    if (ids.length) {
      await this.prisma.wawSession.deleteMany({
        where: { id: { in: ids }, userId },
      })
    }
    return ids
  }

  async updateSessionMeta(
    userId: string,
    sessionId: string,
    patch: SessionMetaPatch,
  ): Promise<SessionRecord | undefined> {
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: {
        ...(patch.activeModelId !== undefined ? { activeModelId: patch.activeModelId } : {}),
        ...(patch.reasoningEffort !== undefined ? { reasoningEffort: patch.reasoningEffort } : {}),
        ...(patch.gitBranch !== undefined ? { gitBranch: patch.gitBranch } : {}),
        ...(patch.gitRemote !== undefined ? { gitRemote: patch.gitRemote } : {}),
        ...(patch.boundWorkflowTemplateId !== undefined
          ? { boundWorkflowTemplateId: patch.boundWorkflowTemplateId || null }
          : {}),
        ...(patch.remoteTargetId !== undefined
          ? { remoteTargetId: patch.remoteTargetId || null }
          : {}),
        ...(patch.workspaceId !== undefined ? { workspaceId: patch.workspaceId || null } : {}),
        updatedAt: new Date(),
      },
    })
    if (row.count === 0) return undefined
    return this.get(userId, sessionId)
  }
}
