// 远程目标元数据：Postgres（有库）；仅测试可走 REMOTE_TARGETS_PATH 文件。
// 有库时：ready() 预热后同步读写内存，异步写穿 DB。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  CreateRemoteTargetRequest,
  RemoteTarget,
  RemoteTargetAuth,
  UpdateRemoteTargetRequest,
} from '@desktop/shared-types'
import type { Prisma } from '@desktop/host/generated/prisma-agent-client'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'remote-targets-store' })

function storePath(): string {
  return process.env.REMOTE_TARGETS_PATH ?? 'data/remote-targets.json'
}

function nowIso(): string {
  return new Date().toISOString()
}

function validateAuth(auth: CreateRemoteTargetRequest['auth']): void {
  if (auth.kind === 'privateKey') {
    if (!String(auth.privateKeyPath ?? '').trim()) throw new Error('privateKeyPath required')
  } else if (auth.kind === 'sshConfig') {
    if (!String(auth.sshConfigHost ?? '').trim()) throw new Error('sshConfigHost required')
  } else if (auth.kind === 'local') {
    return
  } else if (auth.kind === 'agentWs') {
    if (!String(auth.agentId ?? '').trim()) throw new Error('agentId required for agentWs')
  } else {
    throw new Error('unsupported auth kind')
  }
}

function validateCreate(body: CreateRemoteTargetRequest): void {
  if (!String(body.name ?? '').trim()) throw new Error('name required')
  if (!String(body.remoteWorkspaceRoot ?? '').trim())
    throw new Error('remoteWorkspaceRoot required')
  validateAuth(body.auth)
  if (body.auth.kind === 'local') return
  if (body.auth.kind === 'privateKey') {
    const host = String(body.host ?? '').trim()
    if (!host) throw new Error('host required for privateKey auth')
  }
}

function rowToTarget(row: {
  id: string
  name: string
  host: string | null
  port: number | null
  user: string | null
  auth: Prisma.JsonValue
  remoteWorkspaceRoot: string
  createdAt: Date
  updatedAt: Date
}): RemoteTarget {
  return {
    id: row.id,
    name: row.name,
    host: row.host ?? undefined,
    port: row.port ?? undefined,
    user: row.user ?? undefined,
    auth: row.auth as RemoteTargetAuth,
    remoteWorkspaceRoot: row.remoteWorkspaceRoot,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export class RemoteTargetsStore {
  private cache: RemoteTarget[] | null = null
  private writeChain: Promise<void> = Promise.resolve()
  private readonly usePrisma: boolean

  constructor(private readonly prisma?: PrismaService) {
    this.usePrisma = Boolean(prisma) && !process.env.REMOTE_TARGETS_PATH
  }

  /** 启动预热：文件 → DB 迁移 + 加载缓存 */
  async ready(): Promise<void> {
    if (!this.usePrisma || !this.prisma) {
      this.cache = this.loadFile()
      return
    }
    await this.migrateFromFileIfNeeded()
    const rows = await this.prisma.wawRemoteTarget.findMany({ orderBy: { createdAt: 'asc' } })
    this.cache = rows.map(rowToTarget)
  }

  list(): RemoteTarget[] {
    return structuredClone(this.ensureCache())
  }

  get(id: string): RemoteTarget | undefined {
    return this.ensureCache().find((t) => t.id === id)
  }

  create(body: CreateRemoteTargetRequest): RemoteTarget {
    validateCreate(body)
    const t: RemoteTarget = {
      id: `rt-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      name: body.name.trim(),
      host: body.auth.kind === 'local' ? 'local' : body.host?.trim() || undefined,
      port: body.port,
      user: body.user?.trim() || undefined,
      auth: body.auth.kind === 'local' ? { kind: 'local' } : body.auth,
      remoteWorkspaceRoot: body.remoteWorkspaceRoot.trim(),
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    const list = this.ensureCache()
    list.push(t)
    this.persist(list)
    return structuredClone(t)
  }

  update(id: string, body: UpdateRemoteTargetRequest): RemoteTarget | undefined {
    const list = this.ensureCache()
    const idx = list.findIndex((t) => t.id === id)
    if (idx < 0) return undefined
    const cur = list[idx]!
    const nextAuth = body.auth ?? cur.auth
    validateAuth(nextAuth)
    const next: RemoteTarget = {
      ...cur,
      name: body.name !== undefined ? body.name.trim() : cur.name,
      host: body.host !== undefined ? body.host.trim() || undefined : cur.host,
      port: body.port !== undefined ? body.port : cur.port,
      user: body.user !== undefined ? body.user.trim() || undefined : cur.user,
      auth: nextAuth,
      remoteWorkspaceRoot:
        body.remoteWorkspaceRoot !== undefined
          ? body.remoteWorkspaceRoot.trim()
          : cur.remoteWorkspaceRoot,
      updatedAt: nowIso(),
    }
    if (!next.remoteWorkspaceRoot) throw new Error('remoteWorkspaceRoot required')
    list[idx] = next
    this.persist(list)
    return structuredClone(next)
  }

  remove(id: string): boolean {
    const list = this.ensureCache()
    const next = list.filter((t) => t.id !== id)
    if (next.length === list.length) return false
    this.persist(next)
    return true
  }

  private ensureCache(): RemoteTarget[] {
    if (!this.cache) {
      if (this.usePrisma) {
        log.warn('RemoteTargetsStore used before ready(); returning empty until hydrate')
        this.cache = []
      } else {
        this.cache = this.loadFile()
      }
    }
    return this.cache
  }

  private persist(list: RemoteTarget[]): void {
    this.cache = list
    if (this.usePrisma && this.prisma) {
      const snapshot = structuredClone(list)
      this.writeChain = this.writeChain
        .then(() => this.writeAllPrisma(snapshot))
        .catch((err) => {
          log.warn({ err: err instanceof Error ? err.message : String(err) }, 'persist failed')
        })
      return
    }
    this.persistFile(list)
  }

  private async writeAllPrisma(list: RemoteTarget[]): Promise<void> {
    if (!this.prisma) return
    const existing = await this.prisma.wawRemoteTarget.findMany({ select: { id: true } })
    const keep = new Set(list.map((t) => t.id))
    for (const row of existing) {
      if (!keep.has(row.id)) {
        await this.prisma.wawRemoteTarget.delete({ where: { id: row.id } })
      }
    }
    for (const t of list) {
      await this.prisma.wawRemoteTarget.upsert({
        where: { id: t.id },
        create: {
          id: t.id,
          name: t.name,
          host: t.host,
          port: t.port,
          user: t.user,
          auth: t.auth as unknown as Prisma.InputJsonValue,
          remoteWorkspaceRoot: t.remoteWorkspaceRoot,
          createdAt: new Date(t.createdAt),
          updatedAt: new Date(t.updatedAt),
        },
        update: {
          name: t.name,
          host: t.host,
          port: t.port,
          user: t.user,
          auth: t.auth as unknown as Prisma.InputJsonValue,
          remoteWorkspaceRoot: t.remoteWorkspaceRoot,
          updatedAt: new Date(t.updatedAt),
        },
      })
    }
  }

  private async migrateFromFileIfNeeded(): Promise<void> {
    if (!this.prisma) return
    const count = await this.prisma.wawRemoteTarget.count()
    if (count > 0) return
    const legacy = this.loadFile()
    if (legacy.length === 0) return
    for (const t of legacy) {
      await this.prisma.wawRemoteTarget.create({
        data: {
          id: t.id,
          name: t.name,
          host: t.host,
          port: t.port,
          user: t.user,
          auth: t.auth as unknown as Prisma.InputJsonValue,
          remoteWorkspaceRoot: t.remoteWorkspaceRoot,
          createdAt: new Date(t.createdAt),
          updatedAt: new Date(t.updatedAt),
        },
      })
    }
    log.info({ count: legacy.length }, 'migrated remote-targets.json → postgres')
  }

  private loadFile(): RemoteTarget[] {
    const p = storePath()
    if (!existsSync(p)) return []
    try {
      const raw = JSON.parse(readFileSync(p, 'utf8')) as { targets?: RemoteTarget[] }
      return Array.isArray(raw.targets) ? [...raw.targets] : []
    } catch {
      return []
    }
  }

  private persistFile(list: RemoteTarget[]): void {
    const p = storePath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify({ targets: list }, null, 2), 'utf8')
  }
}
