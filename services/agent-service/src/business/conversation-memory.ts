// ConversationMemory：会话上下文 memory + run checkpoint（断点续联）。
// Q55：生产 = L1 进程内存 + L2 Redis + 防抖异步刷 PG（见 PrismaConversationMemory）。
// 单一职责：存 LLM messages（回喂模型）+ UI messages（重连还原）+ checkpoint（中断/HITL）。
import { randomUUID } from 'node:crypto'
import { scrubDsmlArtifacts, scrubDsmlInLlmMessages } from '@waw/llm-compat'
import type {
  CheckpointSummary,
  PendingHitl,
  SessionAssistantBlock,
  SessionGoal,
  SessionMessage,
  SessionPlan,
} from '@waw/shared-types'
import type { LlmMessage } from './llm-provider'

export function scrubDsmlInUiMessages(messages: SessionMessage[]): {
  messages: SessionMessage[]
  changed: boolean
} {
  let changed = false
  const out = messages.map((m) => {
    let next = m
    if (typeof m.text === 'string' && m.text) {
      const text = scrubDsmlArtifacts(m.text)
      if (text !== m.text) {
        changed = true
        next = { ...next, text }
      }
    }
    if (m.blocks?.length) {
      const blocks = scrubUiBlocks(m.blocks)
      if (blocks !== m.blocks) {
        changed = true
        next = { ...next, blocks }
      }
    }
    return next
  })
  return { messages: out, changed }
}

function scrubUiBlocks(blocks: SessionAssistantBlock[]): SessionAssistantBlock[] {
  let changed = false
  const out = blocks.map((b) => {
    if (b.kind !== 'text') return b
    const text = scrubDsmlArtifacts(b.text)
    if (text === b.text) return b
    changed = true
    return { ...b, text }
  })
  return changed ? out : blocks
}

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
}

interface SessionBucket {
  llmMessages: LlmMessage[]
  uiMessages: SessionMessage[]
  checkpoint?: RunCheckpoint
  goal?: SessionGoal | null
  plan?: SessionPlan | null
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
      b = { llmMessages: [], uiMessages: [] }
      this.buckets.set(k, b)
    }
    return b
  }

  setLlmMessages(sessionId: string, userId: string, messages: LlmMessage[]): void {
    this.bucket(sessionId, userId).llmMessages = scrubDsmlInLlmMessages(messages).messages
  }

  getLlmMessages(sessionId: string, userId: string): LlmMessage[] {
    return [...this.bucket(sessionId, userId).llmMessages]
  }

  appendUiMessage(
    sessionId: string,
    userId: string,
    msg: Omit<SessionMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
  ): SessionMessage {
    const scrubbedText = typeof msg.text === 'string' ? scrubDsmlArtifacts(msg.text) : msg.text
    const scrubbedBlocks = msg.blocks?.length ? scrubUiBlocks(msg.blocks) : msg.blocks
    const full: SessionMessage = {
      id: msg.id ?? randomUUID(),
      role: msg.role,
      text: scrubbedText,
      createdAt: msg.createdAt ?? new Date().toISOString(),
      attachments: msg.attachments,
      blocks: scrubbedBlocks,
    }
    this.bucket(sessionId, userId).uiMessages.push(full)
    return full
  }

  getUiMessages(sessionId: string, userId: string): SessionMessage[] {
    return [...this.bucket(sessionId, userId).uiMessages]
  }

  setUiMessages(sessionId: string, userId: string, messages: SessionMessage[]): void {
    this.bucket(sessionId, userId).uiMessages = scrubDsmlInUiMessages(messages).messages
  }

  upsertInProgressAssistant(
    sessionId: string,
    userId: string,
    draft: { requestId: string; text: string; blocks?: SessionAssistantBlock[] },
  ): void {
    const id = inProgressUiMessageId(draft.requestId)
    const b = this.bucket(sessionId, userId)
    const text = scrubDsmlArtifacts(draft.text)
    const blocks = draft.blocks?.length ? scrubUiBlocks(draft.blocks) : draft.blocks
    const idx = b.uiMessages.findIndex((m) => m.id === id)
    if (idx >= 0) {
      const prev = b.uiMessages[idx]!
      b.uiMessages[idx] = { ...prev, text, blocks: blocks ? [...blocks] : blocks }
      return
    }
    b.uiMessages.push({
      id,
      role: 'assistant',
      text,
      createdAt: new Date().toISOString(),
      blocks: blocks ? [...blocks] : blocks,
    })
  }

  removeInProgressAssistant(sessionId: string, userId: string, requestId: string): void {
    const id = inProgressUiMessageId(requestId)
    const b = this.bucket(sessionId, userId)
    b.uiMessages = b.uiMessages.filter((m) => m.id !== id)
  }

  saveCheckpoint(cp: RunCheckpoint): void {
    const b = this.bucket(cp.sessionId, cp.userId)
    b.checkpoint = { ...cp, messages: [...cp.messages], updatedAt: new Date().toISOString() }
  }

  getCheckpoint(sessionId: string, userId: string): RunCheckpoint | undefined {
    const cp = this.bucket(sessionId, userId).checkpoint
    return cp ? { ...cp, messages: [...cp.messages] } : undefined
  }

  clearCheckpoint(sessionId: string, userId: string): void {
    delete this.bucket(sessionId, userId).checkpoint
  }

  purgeSession(sessionId: string, userId: string): void {
    this.buckets.delete(key(userId, sessionId))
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
  }

  getPlan(sessionId: string, userId: string): SessionPlan | null {
    const p = this.bucket(sessionId, userId).plan
    return p ? structuredClone(p) : null
  }

  setPlan(sessionId: string, userId: string, plan: SessionPlan | null): void {
    this.bucket(sessionId, userId).plan = plan ? structuredClone(plan) : null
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
      out.push({ id: randomUUID(), role: 'user', text: m.content, createdAt: now })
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
