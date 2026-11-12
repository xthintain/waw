// ConversationMemory：会话上下文 memory + run checkpoint（断点续联）。
// Q55：生产 = L1 进程内存 + L2 Redis + 防抖异步刷 PG（见 PrismaConversationMemory）。
// 单一职责：存 LLM messages（回喂模型）+ UI messages（重连还原）+ checkpoint（中断/HITL）。
//
// 内存策略（Q74 修正）：L1 不再永久驻留。每个会话 bucket 记录 lastAccess，
// 空闲超过 MEMORY_IDLE_TTL_MS（默认 30 分钟）由 sweepIdle 卸载（保留 Redis/PG 持久化副本）。
// 再次使用（进入/唤醒会话）时经 hydrate 从 Redis/PG 重新加载，实现「用哪个会话才加载哪个」。
import { randomUUID } from 'node:crypto'
import type {
  CheckpointSummary,
  PendingHitl,
  SessionAssistantBlock,
  SessionGoal,
  SessionMessage,
  SessionPlan,
} from '@desktop/shared-types'
import type { LlmMessage } from '@desktop/llm-hub/llm-provider'
import { llmUserText } from '@desktop/llm-hub/llm-provider'
import { stripHistoricalImages } from './strip-historical-images'
import { finalizeStaleInProgress } from './ui-message-blocks'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('conversation-memory', 'db', 'basic')

/** 会话内存驻留阈值：超过该时长未被使用的会话从 L1 卸载（默认 30 分钟）。 */
export const MEMORY_IDLE_TTL_MS = 30 * 60 * 1000

export type CheckpointStatus = 'running' | 'awaiting_hitl' | 'interrupted' | 'completed' | 'failed'

export interface RunCheckpoint {
  requestId: string
  sessionId: string
  userId: string
  status: CheckpointStatus
  /** 已固化的 LLM 对话（含本轮已完成的 tool 回馈）；中断时不含未完成的半截 assistant */
  messages: LlmMessage[]
  /** 中断时已流出但未落盘的 assistant 半截文本（resume 时拼回） */
  partialAssistantText?: string
  pendingHitl?: PendingHitl
  updatedAt: string
}

export interface MemorySnapshot {
  llmMessages: LlmMessage[]
  uiMessages: SessionMessage[]
  checkpoint: RunCheckpoint | null
  goal?: SessionGoal | null
  plan?: SessionPlan | null
}

export interface ConversationMemory {
  /** 用完整 LLM 消息列表覆盖会话（每次 run 结束/轮次更新时调用） */
  setLlmMessages(sessionId: string, userId: string, messages: LlmMessage[]): void
  getLlmMessages(sessionId: string, userId: string): LlmMessage[]
  /** 追加一条面向 UI 的消息 */
  appendUiMessage(
    sessionId: string,
    userId: string,
    msg: Omit<SessionMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
  ): SessionMessage
  getUiMessages(sessionId: string, userId: string): SessionMessage[]
  /** 用 UI 列表整体替换（sync 前重建 / 测试） */
  setUiMessages(sessionId: string, userId: string, messages: SessionMessage[]): void
  /** 流式中落盘半截助手气泡，重连时能还原已输出正文 */
  upsertInProgressAssistant(
    sessionId: string,
    userId: string,
    draft: { requestId: string; text: string; blocks?: SessionAssistantBlock[] },
  ): void
  /** done / 中断定稿前去掉半截草稿，避免与最终气泡重复 */
  removeInProgressAssistant(sessionId: string, userId: string, requestId: string): void
  /** 无活跃 run 时收敛残留 in-progress 草稿（关闭 streaming thinking / running 工具块） */
  finalizeStaleInProgress(sessionId: string, userId: string): boolean
  saveCheckpoint(cp: RunCheckpoint): void
  getCheckpoint(sessionId: string, userId: string): RunCheckpoint | undefined
  clearCheckpoint(sessionId: string, userId: string): void
  /** 删除会话全部 memory（LLM / UI / checkpoint / goal） */
  purgeSession(sessionId: string, userId: string): void
  toSummary(cp: RunCheckpoint): CheckpointSummary | null
  getGoal(sessionId: string, userId: string): SessionGoal | null
  setGoal(sessionId: string, userId: string, goal: SessionGoal | null): void
  getPlan(sessionId: string, userId: string): SessionPlan | null
  setPlan(sessionId: string, userId: string, plan: SessionPlan | null): void
  /** 标记该会话被使用（加载/写入时调用），供 idle 淘汰判定 */
  touch(sessionId: string, userId: string): void
  /** 卸载空闲会话：超过 ttl 且不在 activeKeys 中的 bucket 从 L1 清除（持久化副本保留） */
  sweepIdle(ttlMs: number, activeKeys?: ReadonlySet<string>): string[]
  /** 当前 L1 驻留会话数 */
  size(): number
  /** 该会话是否驻留在 L1 */
  has(sessionId: string, userId: string): boolean
  /** 工程树节点：导出当前会话整包（绑到 timeline object） */
  exportMemorySnapshot(sessionId: string, userId: string): MemorySnapshot
  /** 工程树回溯：用节点上的对话覆盖当前会话 */
  importMemorySnapshot(sessionId: string, userId: string, snap: MemorySnapshot): Promise<void>
}

interface SessionBucket {
  llmMessages: LlmMessage[]
  uiMessages: SessionMessage[]
  checkpoint?: RunCheckpoint
  goal?: SessionGoal | null
  plan?: SessionPlan | null
  /** 最后一次被使用的时间戳（写/读都刷新），用于 idle 卸载判定 */
  lastAccess: number
}

function key(userId: string, sessionId: string): string {
  return `${userId}:${sessionId}`
}

export function inProgressUiMessageId(requestId: string): string {
  return `in-progress:${requestId}`
}

export class InMemoryConversationMemory implements ConversationMemory {
  private readonly buckets = new Map<string, SessionBucket>()

  private bucket(sessionId: string, userId: string): SessionBucket {
    const k = key(userId, sessionId)
    let b = this.buckets.get(k)
    if (!b) {
      b = { llmMessages: [], uiMessages: [], lastAccess: Date.now() }
      this.buckets.set(k, b)
    }
    b.lastAccess = Date.now()
    return b
  }

  setLlmMessages(sessionId: string, userId: string, messages: LlmMessage[]): void {
    const pruned = stripHistoricalImages(messages)
    log.info({ userId, sessionId, count: pruned.length }, 'memory.setLlmMessages')
    this.bucket(sessionId, userId).llmMessages = pruned
  }

  getLlmMessages(sessionId: string, userId: string): LlmMessage[] {
    const b = this.bucket(sessionId, userId)
    const m = [...b.llmMessages]
    log.debug({ userId, sessionId, count: m.length }, 'memory.getLlmMessages')
    return m
  }

  appendUiMessage(
    sessionId: string,
    userId: string,
    msg: Omit<SessionMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
  ): SessionMessage {
    const full: SessionMessage = {
      id: msg.id ?? randomUUID(),
      role: msg.role,
      text: msg.text,
      createdAt: msg.createdAt ?? new Date().toISOString(),
      attachments: msg.attachments,
      blocks: msg.blocks,
    }
    this.bucket(sessionId, userId).uiMessages.push(full)
    log.debug({ userId, sessionId, msgId: full.id, role: full.role }, 'memory.appendUiMessage')
    return full
  }

  getUiMessages(sessionId: string, userId: string): SessionMessage[] {
    const b = this.bucket(sessionId, userId)
    const m = [...b.uiMessages]
    log.debug({ userId, sessionId, count: m.length }, 'memory.getUiMessages')
    return m
  }

  setUiMessages(sessionId: string, userId: string, messages: SessionMessage[]): void {
    log.info({ userId, sessionId, count: messages.length }, 'memory.setUiMessages')
    this.bucket(sessionId, userId).uiMessages = messages
  }

  upsertInProgressAssistant(
    sessionId: string,
    userId: string,
    draft: { requestId: string; text: string; blocks?: SessionAssistantBlock[] },
  ): void {
    const id = inProgressUiMessageId(draft.requestId)
    const b = this.bucket(sessionId, userId)
    const idx = b.uiMessages.findIndex((m) => m.id === id)
    if (idx >= 0) {
      const prev = b.uiMessages[idx]!
      b.uiMessages[idx] = {
        ...prev,
        text: draft.text,
        blocks: draft.blocks ? [...draft.blocks] : draft.blocks,
      }
      log.debug({ userId, sessionId, requestId: draft.requestId }, 'memory.upsertInProgress.update')
      return
    }
    b.uiMessages.push({
      id,
      role: 'assistant',
      text: draft.text,
      createdAt: new Date().toISOString(),
      blocks: draft.blocks ? [...draft.blocks] : draft.blocks,
    })
    log.debug({ userId, sessionId, requestId: draft.requestId }, 'memory.upsertInProgress.create')
  }

  removeInProgressAssistant(sessionId: string, userId: string, requestId: string): void {
    const id = inProgressUiMessageId(requestId)
    const b = this.bucket(sessionId, userId)
    b.uiMessages = b.uiMessages.filter((m) => m.id !== id)
    log.debug({ userId, sessionId, requestId }, 'memory.removeInProgressAssistant')
  }

  finalizeStaleInProgress(sessionId: string, userId: string): boolean {
    const b = this.bucket(sessionId, userId)
    const next = finalizeStaleInProgress(b.uiMessages)
    if (next === b.uiMessages) return false
    b.uiMessages = next
    log.info({ userId, sessionId }, 'memory.finalizeStaleInProgress')
    return true
  }

  saveCheckpoint(cp: RunCheckpoint): void {
    const b = this.bucket(cp.sessionId, cp.userId)
    b.checkpoint = { ...cp, messages: [...cp.messages], updatedAt: new Date().toISOString() }
    log.info(
      { userId: cp.userId, sessionId: cp.sessionId, requestId: cp.requestId, status: cp.status },
      'memory.saveCheckpoint',
    )
  }

  getCheckpoint(sessionId: string, userId: string): RunCheckpoint | undefined {
    const b = this.bucket(sessionId, userId)
    const cp = b.checkpoint
    return cp ? { ...cp, messages: [...cp.messages] } : undefined
  }

  clearCheckpoint(sessionId: string, userId: string): void {
    delete this.bucket(sessionId, userId).checkpoint
    log.debug({ userId, sessionId }, 'memory.clearCheckpoint')
  }

  purgeSession(sessionId: string, userId: string): void {
    this.buckets.delete(key(userId, sessionId))
    log.info({ userId, sessionId }, 'memory.purgeSession')
  }

  touch(sessionId: string, userId: string): void {
    const b = this.buckets.get(key(userId, sessionId))
    if (b) b.lastAccess = Date.now()
  }

  sweepIdle(ttlMs: number, activeKeys?: ReadonlySet<string>): string[] {
    if (ttlMs <= 0) return []
    const now = Date.now()
    const evicted: string[] = []
    for (const [k, b] of this.buckets) {
      if (activeKeys?.has(k)) continue
      if (now - b.lastAccess >= ttlMs) {
        this.buckets.delete(k)
        evicted.push(k)
      }
    }
    if (evicted.length > 0) {
      log.info({ count: evicted.length, ttlMs }, 'memory.sweepIdle.evicted')
    }
    return evicted
  }

  size(): number {
    return this.buckets.size
  }

  has(sessionId: string, userId: string): boolean {
    return this.buckets.has(key(userId, sessionId))
  }

  toSummary(cp: RunCheckpoint): CheckpointSummary | null {
    if (cp.status !== 'awaiting_hitl' && cp.status !== 'interrupted') {
      return null
    }
    return {
      requestId: cp.requestId,
      status: cp.status,
      pendingHitl: cp.pendingHitl,
      updatedAt: cp.updatedAt,
    }
  }

  getGoal(sessionId: string, userId: string): SessionGoal | null {
    const g = this.bucket(sessionId, userId).goal
    return g ? { ...g } : null
  }

  setGoal(sessionId: string, userId: string, goal: SessionGoal | null): void {
    this.bucket(sessionId, userId).goal = goal ? { ...goal } : null
    log.debug({ userId, sessionId, hasGoal: !!goal }, 'memory.setGoal')
  }

  getPlan(sessionId: string, userId: string): SessionPlan | null {
    const p = this.bucket(sessionId, userId).plan
    return p ? structuredClone(p) : null
  }

  setPlan(sessionId: string, userId: string, plan: SessionPlan | null): void {
    this.bucket(sessionId, userId).plan = plan ? structuredClone(plan) : null
    log.debug({ userId, sessionId, hasPlan: !!plan }, 'memory.setPlan')
  }

  exportMemorySnapshot(sessionId: string, userId: string): MemorySnapshot {
    return {
      llmMessages: this.getLlmMessages(sessionId, userId),
      uiMessages: this.getUiMessages(sessionId, userId),
      checkpoint: this.getCheckpoint(sessionId, userId) ?? null,
      goal: this.getGoal(sessionId, userId),
      plan: this.getPlan(sessionId, userId),
    }
  }

  async importMemorySnapshot(
    sessionId: string,
    userId: string,
    snap: MemorySnapshot,
  ): Promise<void> {
    this.setLlmMessages(sessionId, userId, snap.llmMessages ?? [])
    this.setUiMessages(sessionId, userId, snap.uiMessages ?? [])
    if (snap.checkpoint) this.saveCheckpoint(snap.checkpoint)
    else this.clearCheckpoint(sessionId, userId)
    this.setGoal(sessionId, userId, snap.goal ?? null)
    this.setPlan(sessionId, userId, snap.plan ?? null)
  }
}

/**
 * 把 LLM messages 投影为 UI 可读列表（跳过纯 tool 角色；assistant+tool_calls 折叠为提示行）。
 * 用于从 checkpoint.messages 重建 UI（当 uiMessages 尚未写入半截时）。
 */
export function llmMessagesToUi(messages: LlmMessage[]): SessionMessage[] {
  const out: SessionMessage[] = []
  const now = new Date().toISOString()
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ id: randomUUID(), role: 'user', text: llmUserText(m.content), createdAt: now })
    } else if (m.role === 'assistant') {
      const parts: string[] = []
      if (m.content) {
        parts.push(m.content)
      }
      if (m.tool_calls?.length) {
        for (const tc of m.tool_calls) {
          parts.push(`🔧 ${tc.function.name}(${tc.function.arguments.slice(0, 60)})`)
        }
      }
      if (parts.length) {
        out.push({ id: randomUUID(), role: 'assistant', text: parts.join('\n'), createdAt: now })
      }
    }
    // tool 结果已在 runner 事件流里拼进 assistant UI；此处跳过避免重复
  }
  return out
}
