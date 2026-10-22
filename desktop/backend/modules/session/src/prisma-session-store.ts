import { randomUUID } from 'node:crypto'
import type { LlmReasoningEffort } from '@desktop/shared-types'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import type { GitInfoService } from '@desktop/git/git-info.service'
import type { SessionMetaPatch, SessionRecord, SessionStore } from './session-store'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('prisma-session-store', 'db', 'basic')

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
    log.info({ userId, sessionId: id, title }, 'session.create.start')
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
    log.info({ userId, sessionId: id, title }, 'session.create.done')
    return toRecord(row)
  }

  async list(userId: string, opts?: { includeArchived?: boolean }): Promise<SessionRecord[]> {
    log.info({ userId, includeArchived: opts?.includeArchived }, 'session.list.start')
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
    if (!row) {
      log.warn({ userId, sessionId }, 'session.get.notfound')
      return undefined
    }
    return toRecord(row)
  }

  async touch(userId: string, sessionId: string): Promise<void> {
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { updatedAt: new Date() },
    })
    if (row.count === 0) {
      log.warn({ userId, sessionId }, 'session.touch.notfound')
    }
  }

  async rename(userId: string, sessionId: string, title: string): Promise<void> {
    log.info({ userId, sessionId, title }, 'session.rename.start')
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { title, updatedAt: new Date() },
    })
    if (row.count === 0) {
      log.warn({ userId, sessionId }, 'session.rename.notfound')
      return
    }
    log.info({ userId, sessionId, title }, 'session.rename.done')
  }

  async archive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { archived: true, updatedAt: new Date() },
    })
    if (row.count === 0) {
      log.warn({ userId, sessionId }, 'session.archive.notfound')
      return undefined
    }
    log.info({ userId, sessionId }, 'session.archive.done')
    return this.get(userId, sessionId)
  }

  async unarchive(userId: string, sessionId: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.wawSession.updateMany({
      where: { id: sessionId, userId },
      data: { archived: false, updatedAt: new Date() },
    })
    if (row.count === 0) {
      log.warn({ userId, sessionId }, 'session.unarchive.notfound')
      return undefined
    }
    log.info({ userId, sessionId }, 'session.unarchive.done')
    return this.get(userId, sessionId)
  }

  async delete(userId: string, sessionId: string): Promise<boolean> {
    log.info({ userId, sessionId }, 'session.delete.start')
    const row = await this.prisma.wawSession.deleteMany({
      where: { id: sessionId, userId },
    })
    log.info({ userId, sessionId, deleted: row.count > 0 }, 'session.delete.done')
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
    log.info({ userId, count: ids.length }, 'session.clearActive.done')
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
    if (row.count === 0) {
      log.warn({ userId, sessionId }, 'session.updateMeta.notfound')
      return undefined
    }
    log.info({ userId, sessionId }, 'session.updateMeta.done')
    return this.get(userId, sessionId)
  }
}
