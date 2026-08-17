// 工作区 Project CRUD：Prisma（有库）或内存（单测/无库）。
import { randomUUID } from 'node:crypto'
import { Injectable, Optional } from '@nestjs/common'
import type {
  CreateWorkspaceProjectRequest,
  UpdateWorkspaceProjectRequest,
  WorkspaceProject,
} from '@waw/shared-types'
import { PrismaService } from '../../db/prisma.service'
import { normalizeRootPath } from './resolve-execution-roots'

function newId(): string {
  return `wp${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

function normalizeExtraRoots(primary: string, extras: string[] | undefined): string[] {
  const p = normalizeRootPath(primary)
  const out: string[] = []
  for (const raw of extras ?? []) {
    const n = normalizeRootPath(String(raw))
    if (!n || n === p) continue
    if (!out.includes(n)) out.push(n)
  }
  return out
}

function toDto(row: {
  id: string
  userId: string
  name: string
  primaryRoot: string
  extraRoots: unknown
  remoteTargetId: string | null
  archived: boolean
  createdAt: Date | string
  updatedAt: Date | string
  sessionCount?: number
}): WorkspaceProject {
  const extras = Array.isArray(row.extraRoots)
    ? (row.extraRoots as unknown[]).map(String)
    : typeof row.extraRoots === 'string'
      ? (JSON.parse(row.extraRoots) as string[])
      : []
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    primaryRoot: row.primaryRoot,
    extraRoots: extras,
    remoteTargetId: row.remoteTargetId ?? undefined,
    archived: row.archived || undefined,
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : row.createdAt.toISOString(),
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : row.updatedAt.toISOString(),
    sessionCount: row.sessionCount,
  }
}

@Injectable()
export class WorkspaceProjectsStore {
  private readonly mem = new Map<string, WorkspaceProject>()

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  private usePrisma(): boolean {
    return Boolean(this.prisma)
  }

  async list(userId: string, opts?: { includeArchived?: boolean }): Promise<WorkspaceProject[]> {
    if (this.usePrisma() && this.prisma) {
      const rows = await this.prisma.wawWorkspaceProject.findMany({
        where: {
          userId,
          ...(opts?.includeArchived ? {} : { archived: false }),
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        include: { _count: { select: { sessions: true } } },
      })
      return rows.map((r) =>
        toDto({
          ...r,
          sessionCount: r._count.sessions,
        }),
      )
    }
    return [...this.mem.values()]
      .filter((p) => p.userId === userId)
      .filter((p) => (opts?.includeArchived ? true : !p.archived))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async get(userId: string, id: string): Promise<WorkspaceProject | undefined> {
    if (this.usePrisma() && this.prisma) {
      const row = await this.prisma.wawWorkspaceProject.findFirst({
        where: { id, userId },
        include: { _count: { select: { sessions: true } } },
      })
      return row ? toDto({ ...row, sessionCount: row._count.sessions }) : undefined
    }
    const p = this.mem.get(id)
    return p && p.userId === userId ? p : undefined
  }

  async create(userId: string, body: CreateWorkspaceProjectRequest): Promise<WorkspaceProject> {
    const name = String(body.name ?? '').trim() || '未命名工作区'
    const primaryRoot = normalizeRootPath(String(body.primaryRoot ?? ''))
    if (!primaryRoot) throw new Error('primaryRoot required')
    const extraRoots = normalizeExtraRoots(primaryRoot, body.extraRoots)
    const remoteTargetId =
      body.remoteTargetId === null || body.remoteTargetId === undefined
        ? undefined
        : String(body.remoteTargetId).trim() || undefined
    const id = newId()
    const now = new Date()
    if (this.usePrisma() && this.prisma) {
      const row = await this.prisma.wawWorkspaceProject.create({
        data: {
          id,
          userId,
          name,
          primaryRoot,
          extraRoots,
          remoteTargetId: remoteTargetId ?? null,
        },
      })
      return toDto({ ...row, sessionCount: 0 })
    }
    const rec: WorkspaceProject = {
      id,
      userId,
      name,
      primaryRoot,
      extraRoots,
      remoteTargetId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      sessionCount: 0,
    }
    this.mem.set(id, rec)
    return rec
  }

  async update(
    userId: string,
    id: string,
    body: UpdateWorkspaceProjectRequest,
  ): Promise<WorkspaceProject | undefined> {
    const cur = await this.get(userId, id)
    if (!cur) return undefined
    const name = body.name !== undefined ? String(body.name).trim() || cur.name : cur.name
    const primaryRoot =
      body.primaryRoot !== undefined ? normalizeRootPath(body.primaryRoot) : cur.primaryRoot
    if (!primaryRoot) throw new Error('primaryRoot required')
    const extraRoots =
      body.extraRoots !== undefined
        ? normalizeExtraRoots(primaryRoot, body.extraRoots)
        : normalizeExtraRoots(primaryRoot, cur.extraRoots)
    let remoteTargetId = cur.remoteTargetId
    if (body.remoteTargetId !== undefined) {
      remoteTargetId =
        body.remoteTargetId === null ? undefined : String(body.remoteTargetId).trim() || undefined
    }
    const archived = body.archived !== undefined ? Boolean(body.archived) : Boolean(cur.archived)

    if (this.usePrisma() && this.prisma) {
      await this.prisma.wawWorkspaceProject.updateMany({
        where: { id, userId },
        data: {
          name,
          primaryRoot,
          extraRoots,
          remoteTargetId: remoteTargetId ?? null,
          archived,
        },
      })
      return this.get(userId, id)
    }
    const next: WorkspaceProject = {
      ...cur,
      name,
      primaryRoot,
      extraRoots,
      remoteTargetId,
      archived: archived || undefined,
      updatedAt: new Date().toISOString(),
    }
    this.mem.set(id, next)
    return next
  }

  async remove(userId: string, id: string): Promise<boolean> {
    if (this.usePrisma() && this.prisma) {
      const r = await this.prisma.wawWorkspaceProject.deleteMany({ where: { id, userId } })
      return r.count > 0
    }
    const cur = this.mem.get(id)
    if (!cur || cur.userId !== userId) return false
    this.mem.delete(id)
    return true
  }
}
