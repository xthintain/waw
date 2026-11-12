// 会话 memory：L1 进程内存 → L2 Redis → 防抖异步刷 PG（Q55）。
// 内存策略（Q74 修正）：L1 按 idle 卸载——超过 MEMORY_IDLE_TTL_MS（默认 30 分钟）未使用的会话
// 经 sweepIdle 从 L1 移除（Redis/PG 副本保留），再次使用时 hydrate 重新加载。
import type {
  CheckpointSummary,
  SessionAssistantBlock,
  SessionGoal,
  SessionMessage,
  SessionPlan,
} from '@desktop/shared-types'
import { Prisma } from '@desktop/host/generated/prisma-agent-client'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import type { LlmMessage } from '@desktop/llm-hub/llm-provider'
import {
  InMemoryConversationMemory,
  MEMORY_IDLE_TTL_MS,
  type ConversationMemory,
  type MemorySnapshot,
  type RunCheckpoint,
} from './conversation-memory'

export type { MemorySnapshot }
import { memoryRedisKey, type MemoryRedis } from '@desktop/shared/redis'
import { rootLogger } from '@desktop/shared/logger'

const log = rootLogger.child({ module: 'prisma-conversation-memory' })

const PG_FLUSH_DEBOUNCE_MS = 300
/** Redis 热缓存 TTL：7 天 */
const REDIS_TTL_SEC = 7 * 24 * 60 * 60
/** L1 idle 卸载扫描周期 */
const SWEEP_INTERVAL_MS = 60 * 1000
/** L1 idle 卸载阈值：默认 30 分钟未使用即卸载 */
const SWEEP_IDLE_TTL_MS = Number(process.env.MEMORY_IDLE_TTL_MS ?? MEMORY_IDLE_TTL_MS)

/** PG checkpoint 列兼作 goal/plan 持久化载体（无 schema 迁移） */
export const GOAL_STORE_KEY = '_wawGoalStore'
export const PLAN_STORE_KEY = '_wawPlanStore'

export function encodeCheckpointForPg(
  checkpoint: RunCheckpoint | null,
  goal: SessionGoal | null | undefined,
  plan: SessionPlan | null | undefined,
): RunCheckpoint | Record<string, unknown> | null {
  const side: Record<string, unknown> = checkpoint ? { ...checkpoint } : {}
  if (goal) side[GOAL_STORE_KEY] = goal
  if (plan) side[PLAN_STORE_KEY] = plan
  return Object.keys(side).length ? side : null
}

export function decodeCheckpointFromPg(raw: RunCheckpoint | null): {
  checkpoint: RunCheckpoint | null
  goal: SessionGoal | null
  plan: SessionPlan | null
} {
  if (!raw) return { checkpoint: null, goal: null, plan: null }
  const rec = raw as unknown as Record<string, unknown>
  const goal = (rec[GOAL_STORE_KEY] as SessionGoal) ?? null
  const plan = (rec[PLAN_STORE_KEY] as SessionPlan) ?? null
  const rest = { ...rec }
  delete rest[GOAL_STORE_KEY]
  delete rest[PLAN_STORE_KEY]
  const hasRun =
    typeof rest.requestId === 'string' &&
    typeof rest.sessionId === 'string' &&
    typeof rest.status === 'string'
  if (hasRun) {
    return { checkpoint: rest as unknown as RunCheckpoint, goal, plan }
  }
  if (goal || plan) {
    return { checkpoint: null, goal, plan }
  }
  return { checkpoint: raw, goal: null, plan: null }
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
  private readonly sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: MemoryRedis | null = null,
    private readonly debounceMs: number = PG_FLUSH_DEBOUNCE_MS,
    /** 测试可关闭/自定义 idle 扫描 */
    sweepIntervalMs: number = SWEEP_INTERVAL_MS,
    idleTtlMs: number = SWEEP_IDLE_TTL_MS,
  ) {
    if (sweepIntervalMs > 0 && idleTtlMs > 0) {
      this.sweepTimer = setInterval(() => {
        try {
          this.mem.sweepIdle(idleTtlMs)
        } catch (err) {
          log.warn(
            { err: err instanceof Error ? err.message : String(err) },
            'memory idle sweep failed',
          )
        }
      }, sweepIntervalMs)
      this.sweepTimer.unref?.()
    }
  }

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

  upsertInProgressAssistant(
    sessionId: string,
    userId: string,
    draft: { requestId: string; text: string; blocks?: SessionAssistantBlock[] },
  ): void {
    this.mem.upsertInProgressAssistant(sessionId, userId, draft)
    this.enqueueRedisWrite(sessionId, userId)
    this.schedulePgFlush(sessionId, userId)
  }

  removeInProgressAssistant(sessionId: string, userId: string, requestId: string): void {
    this.mem.removeInProgressAssistant(sessionId, userId, requestId)
    this.enqueueRedisWrite(sessionId, userId)
    this.schedulePgFlush(sessionId, userId)
  }

  finalizeStaleInProgress(sessionId: string, userId: string): boolean {
    if (!this.mem.finalizeStaleInProgress(sessionId, userId)) return false
    // 收敛结果必须回写：否则 PG/Redis 里的旧草稿仍是 streaming，下次 hydrate 又把它读回来。
    this.enqueueRedisWrite(sessionId, userId)
    this.schedulePgFlush(sessionId, userId)
    return true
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

  getGoal(sessionId: string, userId: string): SessionGoal | null {
    return this.mem.getGoal(sessionId, userId)
  }

  setGoal(sessionId: string, userId: string, goal: SessionGoal | null): void {
    this.mem.setGoal(sessionId, userId, goal)
    this.enqueueRedisWrite(sessionId, userId)
    void this.flushPgNow(sessionId, userId)
  }

  getPlan(sessionId: string, userId: string): SessionPlan | null {
    return this.mem.getPlan(sessionId, userId)
  }

  setPlan(sessionId: string, userId: string, plan: SessionPlan | null): void {
    this.mem.setPlan(sessionId, userId, plan)
    this.enqueueRedisWrite(sessionId, userId)
    void this.flushPgNow(sessionId, userId)
  }

  touch(sessionId: string, userId: string): void {
    this.mem.touch(sessionId, userId)
  }

  sweepIdle(ttlMs: number, activeKeys?: ReadonlySet<string>): string[] {
    return this.mem.sweepIdle(ttlMs, activeKeys)
  }

  size(): number {
    return this.mem.size()
  }

  has(sessionId: string, userId: string): boolean {
    return this.mem.has(sessionId, userId)
  }

  stopSweep(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer)
  }

  /** 该会话是否驻留在 L1（未卸载） */
  isLoaded(sessionId: string, userId: string): boolean {
    return this.mem.has(sessionId, userId)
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
      this.touch(sessionId, userId)
      return
    }

    if (!bestExternal) {
      // 无外部快照：确认会话被使用，避免空 bucket 因 idle 被提前卸载
      this.touch(sessionId, userId)
      return
    }
    this.applySnapshot(sessionId, userId, bestExternal)
    this.enqueueRedisWrite(sessionId, userId)
  }

  /** 测试 / 显式：立刻把 L1 刷到 PG */
  async flushNow(sessionId: string, userId: string): Promise<void> {
    await this.flushPgNow(sessionId, userId)
  }

  exportMemorySnapshot(sessionId: string, userId: string): MemorySnapshot {
    return this.mem.exportMemorySnapshot(sessionId, userId)
  }

  async importMemorySnapshot(
    sessionId: string,
    userId: string,
    snap: MemorySnapshot,
  ): Promise<void> {
    await this.mem.importMemorySnapshot(sessionId, userId, snap)
    this.enqueueRedisWrite(sessionId, userId)
    // 工程树恢复不能只报告 L1 写入成功：必须等待 PG 可恢复副本落盘。
    await this.flushPgNow(sessionId, userId, true)
  }

  private applySnapshot(sessionId: string, userId: string, snap: MemorySnapshot): void {
    this.mem.setLlmMessages(sessionId, userId, snap.llmMessages)
    this.mem.setUiMessages(sessionId, userId, snap.uiMessages)
    if (snap.checkpoint) this.mem.saveCheckpoint(snap.checkpoint)
    else this.mem.clearCheckpoint(sessionId, userId)
    this.mem.setGoal(sessionId, userId, snap.goal ?? null)
    this.mem.setPlan(sessionId, userId, snap.plan ?? null)
  }

  private snapshot(sessionId: string, userId: string): MemorySnapshot {
    return {
      llmMessages: this.mem.getLlmMessages(sessionId, userId),
      uiMessages: this.mem.getUiMessages(sessionId, userId),
      checkpoint: this.mem.getCheckpoint(sessionId, userId) ?? null,
      goal: this.mem.getGoal(sessionId, userId),
      plan: this.mem.getPlan(sessionId, userId),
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

  private async flushPgNow(sessionId: string, userId: string, strict = false): Promise<void> {
    this.cancelPgFlush(sessionId, userId)
    const snap = this.snapshot(sessionId, userId)
    const encodedCheckpoint = encodeCheckpointForPg(snap.checkpoint, snap.goal, snap.plan)
    try {
      // memory 行以 sessionId 为主键；userId 必须与该 session 的 owner 对齐，
      // 否则其它账号/历史错误写入会让 owner 在 readPg({sessionId,userId}) 读不到（会话“成果”丢失）。
      const owner = await this.prisma.wawSession.findFirst({
        where: { id: sessionId },
        select: { userId: true },
      })
      if (!owner) {
        if (strict) throw new Error(`session ${sessionId} not found during strict memory restore`)
        return // session 已删除/不存在：无必要写入
      }
      const memoryUserId = owner.userId
      await this.prisma.wawSessionMemory.upsert({
        where: { sessionId },
        create: {
          sessionId,
          userId: memoryUserId,
          llmMessages: snap.llmMessages as Prisma.InputJsonValue,
          uiMessages: snap.uiMessages as unknown as Prisma.InputJsonValue,
          checkpoint:
            encodedCheckpoint === null
              ? Prisma.JsonNull
              : (encodedCheckpoint as unknown as Prisma.InputJsonValue),
        },
        update: {
          userId: memoryUserId,
          llmMessages: snap.llmMessages as Prisma.InputJsonValue,
          uiMessages: snap.uiMessages as unknown as Prisma.InputJsonValue,
          checkpoint:
            encodedCheckpoint === null
              ? Prisma.JsonNull
              : (encodedCheckpoint as unknown as Prisma.InputJsonValue),
        },
      })
    } catch (err) {
      log.warn(
        { sessionId, userId, err: err instanceof Error ? err.message : String(err) },
        'pg flush failed',
      )
      if (strict) throw err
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
      const decoded = decodeCheckpointFromPg(parseJson<RunCheckpoint | null>(row.checkpoint, null))
      return {
        llmMessages: parseJson<LlmMessage[]>(row.llmMessages, []),
        uiMessages: parseJson<SessionMessage[]>(row.uiMessages, []),
        checkpoint: decoded.checkpoint,
        goal: decoded.goal,
        plan: decoded.plan,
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
      const decoded = decodeCheckpointFromPg(parsed.checkpoint ?? null)
      return {
        llmMessages: parsed.llmMessages ?? [],
        uiMessages: parsed.uiMessages ?? [],
        checkpoint: decoded.checkpoint,
        goal: parsed.goal ?? decoded.goal,
        plan: parsed.plan ?? decoded.plan,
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
