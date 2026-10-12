// e2b sandbox 连接历史 store：持久化连接过的 sandbox，供复用。
// 有 prisma 时写 DB（waw_e2b_sandbox_history）；无 prisma 走 JSON 文件（测试/无库）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { E2bSandboxConfig } from './e2b-sandbox.connector'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('e2b-history-store', 'db', 'basic')

export interface E2bSandboxHistoryRecord {
  id: string
  name?: string
  apiUrl?: string
  sandboxUrl?: string
  apiKey?: string
  domain?: string
  template?: string
  debug: boolean
  sandboxId?: string
  createdAt: string
  updatedAt: string
}

function historyPath(): string {
  return process.env.E2B_HISTORY_PATH ?? 'data/e2b-sandbox-history.json'
}

function nowIso(): string {
  return new Date().toISOString()
}

/** apiKey 脱敏。 */
export function maskApiKey(key?: string): string | undefined {
  if (!key) return undefined
  return key.length > 4 ? `${'*'.repeat(Math.max(0, key.length - 4))}${key.slice(-4)}` : '****'
}

export class E2bSandboxHistoryStore {
  private readonly usePrisma: boolean

  constructor(private readonly prisma?: PrismaService) {
    this.usePrisma = Boolean(prisma) && !process.env.E2B_HISTORY_PATH
  }

  /** 记录（按 sandboxId 或 apiUrl+sandboxUrl 匹配，已存在则更新）。有 prisma 写 DB，否则写文件。 */
  async record(cfg: E2bSandboxConfig): Promise<void> {
    log.debug({ event: 'e2b_history.record.start', sandboxId: cfg.sandboxId, db: this.usePrisma })
    const t0 = Date.now()
    if (this.usePrisma && this.prisma) {
      const p = this.prisma
      try {
        const existing = await p.wawE2bSandboxHistory.findFirst({
          where: {
            OR: [
              ...(cfg.sandboxId ? [{ sandboxId: cfg.sandboxId }] : []),
              ...(cfg.apiUrl || cfg.sandboxUrl
                ? [{ apiUrl: cfg.apiUrl ?? null, sandboxUrl: cfg.sandboxUrl ?? null }]
                : []),
            ],
          },
        })
        const data = {
          apiUrl: cfg.apiUrl,
          sandboxUrl: cfg.sandboxUrl,
          apiKey: cfg.apiKey,
          domain: cfg.domain,
          template: cfg.template,
          debug: cfg.debug ?? false,
          sandboxId: cfg.sandboxId,
        }
        if (existing) {
          await p.wawE2bSandboxHistory.update({ where: { id: existing.id }, data })
        } else {
          await p.wawE2bSandboxHistory.create({ data })
        }
        log.info({
          event: 'e2b_history.record.done',
          ms: Date.now() - t0,
          db: true,
          sandboxId: cfg.sandboxId,
          updated: Boolean(existing),
        })
        return
      } catch (err) {
        log.warn({
          event: 'e2b_history.record.failed',
          ms: Date.now() - t0,
          db: true,
          err: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    }
    this.recordFile(cfg)
    log.info({
      event: 'e2b_history.record.done',
      ms: Date.now() - t0,
      db: false,
      sandboxId: cfg.sandboxId,
    })
  }

  private recordFile(cfg: E2bSandboxConfig): void {
    const list = this.loadFile()
    const now = nowIso()
    const existing = list.find(
      (r) =>
        (cfg.sandboxId && r.sandboxId === cfg.sandboxId) ||
        (!cfg.sandboxId && r.apiUrl === cfg.apiUrl && r.sandboxUrl === cfg.sandboxUrl),
    )
    if (existing) {
      Object.assign(existing, {
        apiUrl: cfg.apiUrl,
        sandboxUrl: cfg.sandboxUrl,
        apiKey: cfg.apiKey,
        domain: cfg.domain,
        template: cfg.template,
        debug: cfg.debug ?? false,
        sandboxId: cfg.sandboxId,
        updatedAt: now,
      })
    } else {
      list.push({
        id: `eh-${Math.random().toString(36).slice(2, 12)}`,
        apiUrl: cfg.apiUrl,
        sandboxUrl: cfg.sandboxUrl,
        apiKey: cfg.apiKey,
        domain: cfg.domain,
        template: cfg.template,
        debug: cfg.debug ?? false,
        sandboxId: cfg.sandboxId,
        createdAt: now,
        updatedAt: now,
      })
    }
    this.saveFile(list)
  }

  /** 最近 N 条（脱敏 apiKey）。 */
  async list(limit = 50): Promise<E2bSandboxHistoryRecord[]> {
    log.debug({ event: 'e2b_history.list.start', limit, db: this.usePrisma })
    if (this.usePrisma && this.prisma) {
      const rows = await this.prisma.wawE2bSandboxHistory.findMany({
        orderBy: { updatedAt: 'desc' },
        take: limit,
      })
      log.info({ event: 'e2b_history.list.done', db: true, count: rows.length })
      return rows.map((r) => ({
        id: r.id,
        name: r.name ?? undefined,
        apiUrl: r.apiUrl ?? undefined,
        sandboxUrl: r.sandboxUrl ?? undefined,
        apiKey: maskApiKey(r.apiKey ?? undefined),
        domain: r.domain ?? undefined,
        template: r.template ?? undefined,
        debug: r.debug,
        sandboxId: r.sandboxId ?? undefined,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }))
    }
    const out = this.loadFile()
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .slice(0, limit)
      .map((r) => ({ ...r, apiKey: maskApiKey(r.apiKey) }))
    log.info({ event: 'e2b_history.list.done', db: false, count: out.length })
    return out
  }

  async getById(id: string): Promise<E2bSandboxHistoryRecord | undefined> {
    log.debug({ event: 'e2b_history.get_by_id.start', id, db: this.usePrisma })
    if (this.usePrisma && this.prisma) {
      const r = await this.prisma.wawE2bSandboxHistory.findUnique({ where: { id } })
      if (!r) return undefined
      return {
        id: r.id,
        name: r.name ?? undefined,
        apiUrl: r.apiUrl ?? undefined,
        sandboxUrl: r.sandboxUrl ?? undefined,
        apiKey: r.apiKey ?? undefined,
        domain: r.domain ?? undefined,
        template: r.template ?? undefined,
        debug: r.debug,
        sandboxId: r.sandboxId ?? undefined,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }
    }
    return this.loadFile().find((r) => r.id === id)
  }

  async getBySandboxId(sandboxId: string): Promise<E2bSandboxHistoryRecord | undefined> {
    log.debug({ event: 'e2b_history.get_by_sandbox.start', sandboxId, db: this.usePrisma })
    if (this.usePrisma && this.prisma) {
      const r = await this.prisma.wawE2bSandboxHistory.findUnique({ where: { sandboxId } })
      if (!r) return undefined
      return {
        id: r.id,
        name: r.name ?? undefined,
        apiUrl: r.apiUrl ?? undefined,
        sandboxUrl: r.sandboxUrl ?? undefined,
        apiKey: r.apiKey ?? undefined,
        domain: r.domain ?? undefined,
        template: r.template ?? undefined,
        debug: r.debug,
        sandboxId: r.sandboxId ?? undefined,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }
    }
    return this.loadFile().find((r) => r.sandboxId === sandboxId)
  }

  private loadFile(): E2bSandboxHistoryRecord[] {
    try {
      const raw = readFileSync(historyPath(), 'utf8')
      return JSON.parse(raw) as E2bSandboxHistoryRecord[]
    } catch {
      return []
    }
  }

  private saveFile(list: E2bSandboxHistoryRecord[]): void {
    const p = historyPath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(list, null, 2))
  }
}
