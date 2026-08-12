// 会话 memory：L1 进程内存 → L2 Redis → 防抖异步刷 PG（Q55）。
import type { CheckpointSummary, SessionMessage } from '@waw/shared-types'
import { Prisma } from '../../../generated/prisma-agent-client'
import type { PrismaService } from '../../db/prisma.service'
import type { LlmMessage } from '../llm-provider'
import {
  InMemoryConversationMemory,
  type ConversationMemory,
  type RunCheckpoint,
} from '../conversation-memory'
import { memoryRedisKey, type MemoryRedis } from '../../shared/redis'
import { rootLogger } from '../../shared/logger'

const log = rootLogger.child({ module: 'prisma-conversation-memory' })

const PG_FLUSH_DEBOUNCE_MS = 300
/** Redis 热缓存 TTL：7 天 */
const REDIS_TTL_SEC = 7 * 24 * 60 * 60

interface MemorySnapshot {
  llmMessages: LlmMessage[]
  uiMessages: SessionMessage[]
  checkpoint: RunCheckpoint | null
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback
  return raw as T
}

function bucketKey(userId: string, sessionId: string): string {
  return `${userId}:${sessionId}`
}

/** 用消息条数衡量快照完整度；避免短/旧快照覆盖长/新快照 */
export function snapshotRichness(snap: MemorySnapshot | null | undefined): number {
  if (!snap) return -1
  return (
    snap.uiMessages.length * 1_000_000 + snap.llmMessages.length * 1_000 + (snap.checkpoint ? 1 : 0)
  )
}

export function pickRicherSnapshot(
  a: MemorySnapshot | null | undefined,
  b: MemorySnapshot | null | undefined,
): MemorySnapshot | null {
  if (snapshotRichness(b) > snapshotRichness(a)) return b ?? null
  return a ?? null
}

export class PrismaConversationMemory implements ConversationMemory {
  private readonly mem = new InMemoryConversationMemory()
  private readonly flushTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 同 session 的 Redis 写串行化，避免乱序 set 把新快照盖成旧快照 */
  private readonly redisWriteChain = new Map<string, Promise<void>>()
  private redisOk = true

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: MemoryRedis | null = null,
    private readonly debounceMs: number = PG_FLUSH_DEBOUNCE_MS,
  ) {}

  setLlmMessages(sessionId: string, userId: string, messages: LlmMessage[]): void {
    this.mem.setLlmMessages(sessionId, userId, messages)
    this.enqueueRedisWrite(sessionId, userId)
    this.schedulePgFlush(sessionId, userId)
  }

  getLlmMessages(sessionId: string, userId: string): LlmMessage[] {
    return this.mem.getLlmMessages(sessionId, userId)
  }

  appendUiMessage(
    sessionId: string,
    userId: string,
    msg: Omit<SessionMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
  ): SessionMessage {
    const full = this.mem.appendUiMessage(sessionId, userId, msg)
    this.enqueueRedisWrite(sessionId, userId)
    this.schedulePgFlush(sessionId, userId)
    return full
  }

  getUiMessages(sessionId: string, userId: string): SessionMessage[] {
    return this.mem.getUiMessages(sessionId, userId)
  }

  setUiMessages(sessionId: string, userId: string, messages: SessionMessage[]): void {
    this.mem.setUiMessages(sessionId, userId, messages)
    this.enqueueRedisWrite(sessionId, userId)
    this.schedulePgFlush(sessionId, userId)
  }

  saveCheckpoint(cp: RunCheckpoint): void {
    this.mem.saveCheckpoint(cp)
    this.enqueueRedisWrite(cp.sessionId, cp.userId)
    // checkpoint 关键路径：立即刷 PG（中断 / HITL / failed）
    void this.flushPgNow(cp.sessionId, cp.userId)
  }

  getCheckpoint(sessionId: string, userId: string): RunCheckpoint | undefined {
    return this.mem.getCheckpoint(sessionId, userId)
  }

  clearCheckpoint(sessionId: string, userId: string): void {
    this.mem.clearCheckpoint(sessionId, userId)
    this.enqueueRedisWrite(sessionId, userId)
    void this.flushPgNow(sessionId, userId)
  }

  purgeSession(sessionId: string, userId: string): void {
    this.cancelPgFlush(sessionId, userId)
    this.mem.purgeSession(sessionId, userId)
    void this.deleteRedis(sessionId, userId)
    void this.prisma.wawSessionMemory.deleteMany({ where: { sessionId, userId } }).catch((err) => {
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'purgeSession pg failed',
      )
    })
  }

  toSummary(cp: RunCheckpoint): CheckpointSummary | null {
    return this.mem.toSummary(cp)
  }

  /**
   * sync / 启动：在 Redis、PG、已有 L1 中取更完整的快照。
   * 禁止用更短的 Redis 缓存覆盖更完整的 L1/PG（此前会导致重进会话 UI 丢失）。
   */
  async hydrate(sessionId: string, userId: string): Promise<void> {
    const fromRedis = await this.readRedis(sessionId, userId)
    const fromPg = await this.readPg(sessionId, userId)
    const bestExternal = pickRicherSnapshot(fromRedis, fromPg)
    const l1 = this.snapshot(sessionId, userId)
    const l1Warm = l1.uiMessages.length > 0 || l1.llmMessages.length > 0

    if (l1Warm && snapshotRichness(l1) >= snapshotRichness(bestExternal)) {
      // 本进程已有更新/更完整数据：保留 L1，并回写 Redis 纠正脏缓存
      this.enqueueRedisWrite(sessionId, userId)
      if (snapshotRichness(l1) > snapshotRichness(fromPg)) {
        this.schedulePgFlush(sessionId, userId)
      }
      return
    }

    if (!bestExternal) return
    this.applySnapshot(sessionId, userId, bestExternal)
    this.enqueueRedisWrite(sessionId, userId)
  }

  /** 测试 / 显式：立刻把 L1 刷到 PG */
  async flushNow(sessionId: string, userId: string): Promise<void> {
    await this.flushPgNow(sessionId, userId)
  }

  private applySnapshot(sessionId: string, userId: string, snap: MemorySnapshot): void {
    this.mem.setLlmMessages(sessionId, userId, snap.llmMessages)
    this.mem.setUiMessages(sessionId, userId, snap.uiMessages)
    if (snap.checkpoint) this.mem.saveCheckpoint(snap.checkpoint)
    else this.mem.clearCheckpoint(sessionId, userId)
  }

  private snapshot(sessionId: string, userId: string): MemorySnapshot {
    return {
      llmMessages: this.mem.getLlmMessages(sessionId, userId),
      uiMessages: this.mem.getUiMessages(sessionId, userId),
      checkpoint: this.mem.getCheckpoint(sessionId, userId) ?? null,
    }
  }

  private schedulePgFlush(sessionId: string, userId: string): void {
    const k = bucketKey(userId, sessionId)
    const prev = this.flushTimers.get(k)
    if (prev) clearTimeout(prev)
    this.flushTimers.set(
      k,
      setTimeout(() => {
        this.flushTimers.delete(k)
        void this.flushPgNow(sessionId, userId)
      }, this.debounceMs),
    )
  }

  private cancelPgFlush(sessionId: string, userId: string): void {
    const k = bucketKey(userId, sessionId)
    const t = this.flushTimers.get(k)
    if (t) clearTimeout(t)
    this.flushTimers.delete(k)
  }

  private async flushPgNow(sessionId: string, userId: string): Promise<void> {
    this.cancelPgFlush(sessionId, userId)
    const snap = this.snapshot(sessionId, userId)
    try {
      await this.prisma.wawSessionMemory.upsert({
        where: { sessionId },
        create: {
          sessionId,
          userId,
          llmMessages: snap.llmMessages as Prisma.InputJsonValue,
          uiMessages: snap.uiMessages as unknown as Prisma.InputJsonValue,
          checkpoint:
            snap.checkpoint === null
              ? Prisma.JsonNull
              : (snap.checkpoint as unknown as Prisma.InputJsonValue),
        },
        update: {
          userId,
          llmMessages: snap.llmMessages as Prisma.InputJsonValue,
          uiMessages: snap.uiMessages as unknown as Prisma.InputJsonValue,
          checkpoint:
            snap.checkpoint === null
              ? Prisma.JsonNull
              : (snap.checkpoint as unknown as Prisma.InputJsonValue),
        },
      })
    } catch (err) {
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'pg flush failed',
      )
    }
  }

  private enqueueRedisWrite(sessionId: string, userId: string): void {
    if (!this.redis || !this.redisOk) return
    const k = bucketKey(userId, sessionId)
    const prev = this.redisWriteChain.get(k) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(() => this.writeRedisSnapshot(sessionId, userId))
    this.redisWriteChain.set(k, next)
    void next.finally(() => {
      if (this.redisWriteChain.get(k) === next) this.redisWriteChain.delete(k)
    })
  }

  /** 执行时再拍 L1 快照，保证串行链路上始终写入最新内容 */
  private async writeRedisSnapshot(sessionId: string, userId: string): Promise<void> {
    if (!this.redis || !this.redisOk) return
    const key = memoryRedisKey(userId, sessionId)
    const payload = JSON.stringify(this.snapshot(sessionId, userId))
    try {
      await this.redis.set(key, payload, 'EX', REDIS_TTL_SEC)
    } catch (err) {
      this.redisOk = false
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'redis write failed; L2 degraded',
      )
    }
  }

  private async readPg(sessionId: string, userId: string): Promise<MemorySnapshot | null> {
    try {
      const row = await this.prisma.wawSessionMemory.findFirst({
        where: { sessionId, userId },
      })
      if (!row) return null
      return {
        llmMessages: parseJson<LlmMessage[]>(row.llmMessages, []),
        uiMessages: parseJson<SessionMessage[]>(row.uiMessages, []),
        checkpoint: parseJson<RunCheckpoint | null>(row.checkpoint, null),
      }
    } catch (err) {
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'pg read failed',
      )
      return null
    }
  }

  private async readRedis(sessionId: string, userId: string): Promise<MemorySnapshot | null> {
    if (!this.redis || !this.redisOk) return null
    try {
      const raw = await this.redis.get(memoryRedisKey(userId, sessionId))
      if (!raw) return null
      const parsed = JSON.parse(raw) as MemorySnapshot
      return {
        llmMessages: parsed.llmMessages ?? [],
        uiMessages: parsed.uiMessages ?? [],
        checkpoint: parsed.checkpoint ?? null,
      }
    } catch (err) {
      this.redisOk = false
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'redis read failed; L2 degraded',
      )
      return null
    }
  }

  private async deleteRedis(sessionId: string, userId: string): Promise<void> {
    if (!this.redis || !this.redisOk) return
    try {
      await this.redis.del(memoryRedisKey(userId, sessionId))
    } catch (err) {
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'redis delete failed',
      )
    }
  }
}
