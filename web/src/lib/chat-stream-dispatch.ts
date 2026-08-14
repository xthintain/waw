// Chat 流事件分发：按 event.type 路由，避免 ChatPage 内长 if 链。
import type { Dispatch, SetStateAction } from 'react'
import type {
  AgentStreamEvent,
  CallToolResult,
  CheckpointSummary,
  SessionMessage,
  SessionRuntimeMeta,
} from '@waw/shared-types'
import {
  appendAssistantThinking,
  appendAssistantToken,
  appendAssistantToolCall,
  assistantBlocksFromSession,
  ensureBlocks,
  finishAssistantTool,
  finishOpenThinking,
  textFromBlocks,
  type AssistantBlock,
} from './assistant-blocks'
import { goalContinuationPrompt, readGoal } from './slash/goal-store'
import type { ChatRunStatus } from '../components/chat/ChatStatusBar'
import type { ChatSubmitPayload } from '../components/chat/ChatInput'
import { createLogger } from '../shared/logger'
import { useWorkflowRunStore } from '../stores/workflow-run.store'

const log = createLogger('chat-stream')

type WorkflowRunDiscovery = { runId: string; sessionId: string }
type ToolCallMeta = { tool: string; sessionId?: string }

const toolCallMetaByKey = new Map<string, ToolCallMeta>()

function toolCallKey(requestId: string, callId: string): string {
  return `${requestId}:${callId}`
}

function sessionIdFromArgs(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const raw = (args as Record<string, unknown>).sessionId
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

function objectFromToolResult(result: CallToolResult): Record<string, unknown> | null {
  for (const item of result.content) {
    if (
      item.type === 'json' &&
      item.json &&
      typeof item.json === 'object' &&
      !Array.isArray(item.json)
    ) {
      return item.json as Record<string, unknown>
    }
    if (item.type !== 'text') continue
    try {
      const parsed = JSON.parse(item.text) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 非 JSON 文本不是 workflow_run 摘要，交给普通工具卡片渲染。
    }
  }
  return null
}

export function discoverWorkflowRunFromToolResult(
  result: CallToolResult,
  fallbackSessionId?: string | null,
): WorkflowRunDiscovery | null {
  if (result.isError) return null
  const parsed = objectFromToolResult(result)
  const runId = typeof parsed?.id === 'string' && parsed.id.trim() ? parsed.id.trim() : undefined
  const sessionId =
    typeof parsed?.sessionId === 'string' && parsed.sessionId.trim()
      ? parsed.sessionId.trim()
      : typeof fallbackSessionId === 'string' && fallbackSessionId.trim()
        ? fallbackSessionId.trim()
        : undefined
  return runId && sessionId ? { runId, sessionId } : null
}

function activateWorkflowRunFromToolResult(
  event: Extract<AgentStreamEvent, { type: 'tool_result' }>,
  ctx: ChatStreamCtx,
): void {
  const key = toolCallKey(event.requestId, event.callId)
  const meta = toolCallMetaByKey.get(key)
  toolCallMetaByKey.delete(key)
  // workflow_run：自由建图提交；workflow_fill_run：模板填参提交。二者都要挂进度轨。
  if (meta?.tool !== 'workflow_run' && meta?.tool !== 'workflow_fill_run') return
  const discovered = discoverWorkflowRunFromToolResult(
    event.result,
    meta.sessionId ?? ctx.sessionIdRef.current,
  )
  if (!discovered) return
  useWorkflowRunStore.getState().setActiveRunId(discovered.sessionId, discovered.runId)
}

export interface ChatUiMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  requestId: string | null
  streaming: boolean
  attachments?: import('@waw/shared-types').AttachmentRef[]
  blocks?: AssistantBlock[]
}

export interface ChatStreamCtx {
  sessionIdRef: { current: string | null }
  runStartedAt: { current: number | null }
  goalContinueRef: { current: boolean }
  goalContinueCountRef: { current: number }
  llm: {
    selected?: { model: { contextTokens?: number; compressThresholdTokens?: number } } | null
    applySessionMeta: (meta?: SessionRuntimeMeta) => void
  }
  setActiveSessionId: (id: string | null) => void
  bumpSessionList: () => void
  setMessages: Dispatch<SetStateAction<ChatUiMessage[]>>
  setSessionLoading: (v: boolean) => void
  setCheckpoint: (v: CheckpointSummary | null) => void
  setRunStatus: Dispatch<SetStateAction<ChatRunStatus | null>>
  setBusy: (v: boolean) => void
  setActiveRequestId: (v: string | null) => void
  setPendingHtl: (v: import('@waw/shared-types').PendingHitl | null) => void
  sendRun: (payload: ChatSubmitPayload) => void
  applySessionMessages: (list: SessionMessage[]) => void
}

type HandlerMap = {
  [K in AgentStreamEvent['type']]?: (
    event: Extract<AgentStreamEvent, { type: K }>,
    ctx: ChatStreamCtx,
  ) => void
}

const toolCallByName: Record<
  string,
  (event: Extract<AgentStreamEvent, { type: 'tool_call' }>, ctx: ChatStreamCtx) => void
> = {
  session: (event, ctx) => {
    const args = event.args as { sessionId?: string }
    if (args.sessionId) {
      ctx.sessionIdRef.current = args.sessionId
      ctx.setActiveSessionId(args.sessionId)
      ctx.bumpSessionList()
    }
    ctx.setMessages((prev) =>
      prev.map((m) =>
        m.requestId === null && m.streaming ? { ...m, requestId: event.requestId } : m,
      ),
    )
    ctx.setActiveRequestId(event.requestId)
    ctx.setCheckpoint(null)
  },
}

function handleGenericToolCall(
  event: Extract<AgentStreamEvent, { type: 'tool_call' }>,
  ctx: ChatStreamCtx,
): void {
  ctx.setMessages((prev) =>
    prev.map((m) => {
      if (m.requestId !== event.requestId || !m.streaming) return m
      const base = ensureBlocks(m.blocks, m.text)
      const blocks = appendAssistantToolCall(base, event.callId, event.tool, event.args)
      return { ...m, blocks, text: textFromBlocks(blocks) }
    }),
  )
}

const handlers: HandlerMap = {
  memory_sync: (event, ctx) => {
    const expected = ctx.sessionIdRef.current
    if (!expected || expected === 'new' || event.sessionId !== expected) {
      log.info('ignore stale memory_sync', { expected, got: event.sessionId })
      return
    }
    ctx.setActiveSessionId(event.sessionId)
    ctx.applySessionMessages(event.messages)
    ctx.setSessionLoading(false)
    ctx.setCheckpoint(event.checkpoint)
    ctx.llm.applySessionMeta(event.sessionMeta)
    {
      const meta = event.sessionMeta
      const limitTokens = meta?.limitTokens ?? ctx.llm.selected?.model.contextTokens ?? 128000
      const thresholdTokens =
        meta?.thresholdTokens ??
        ctx.llm.selected?.model.compressThresholdTokens ??
        Math.floor(limitTokens * 0.8)
      ctx.setRunStatus((s) => ({
        usedTokens: meta?.usedTokens ?? s?.usedTokens ?? 0,
        limitTokens,
        thresholdTokens,
        compressed: meta?.compressed ?? false,
        elapsedMs: 0,
        running: false,
        gitBranch: meta?.gitBranch ?? s?.gitBranch,
        gitRemote: meta?.gitRemote ?? s?.gitRemote,
      }))
    }
    if (event.checkpoint?.status === 'awaiting_hitl' && event.checkpoint.pendingHitl) {
      ctx.setPendingHtl(event.checkpoint.pendingHitl)
    }
  },

  run_started: (event, ctx) => {
    ctx.runStartedAt.current = Date.parse(event.startedAt)
    ctx.setRunStatus((s) => ({
      usedTokens: s?.usedTokens ?? 0,
      limitTokens: ctx.llm.selected?.model.contextTokens ?? 128000,
      thresholdTokens: ctx.llm.selected?.model.compressThresholdTokens ?? 100000,
      compressed: false,
      elapsedMs: 0,
      running: true,
      gitBranch: s?.gitBranch,
      gitRemote: s?.gitRemote,
    }))
  },

  context_stats: (event, ctx) => {
    ctx.setRunStatus((s) => ({
      usedTokens: event.usedTokens,
      limitTokens: event.limitTokens,
      thresholdTokens: event.thresholdTokens,
      compressed: event.compressed,
      elapsedMs: s?.elapsedMs ?? 0,
      running: s?.running ?? true,
      gitBranch: s?.gitBranch,
      gitRemote: s?.gitRemote,
    }))
  },

  run_timing: (event, ctx) => {
    // 只更新权威耗时；不得清 runStartedAt / 不得把 running 置 false。
    // 过早的 run_timing（若乱序）不得造成「提前 finished」观感；结束只认 done/error/interrupted。
    ctx.setRunStatus((s) => {
      if (!s) return s
      if (s.running) return s
      return { ...s, elapsedMs: event.elapsedMs }
    })
  },

  tool_call: (event, ctx) => {
    toolCallMetaByKey.set(toolCallKey(event.requestId, event.callId), {
      tool: event.tool,
      sessionId: sessionIdFromArgs(event.args),
    })
    const named = toolCallByName[event.tool]
    if (named) named(event, ctx)
    else handleGenericToolCall(event, ctx)
  },

  tool_result: (event, ctx) => {
    activateWorkflowRunFromToolResult(event, ctx)
    ctx.setMessages((prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = finishAssistantTool(base, event.callId, event.result)
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  human_in_the_loop: (event, ctx) => {
    ctx.setPendingHtl({
      callId: event.callId,
      prompt: event.prompt,
      kind: event.kind,
      shell: event.shell,
    })
  },

  token: (event, ctx) => {
    ctx.setMessages((prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = appendAssistantToken(base, event.text)
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  thinking: (event, ctx) => {
    ctx.setMessages((prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = appendAssistantThinking(base, event.text)
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  interrupted: (event, ctx) => {
    ctx.runStartedAt.current = null
    ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
    ctx.setMessages((prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const blocks = finishOpenThinking(ensureBlocks(m.blocks, m.text))
        return {
          ...m,
          blocks,
          text: `${textFromBlocks(blocks)}\n\n*[已中断 · ${event.reason}]*`,
          streaming: false,
        }
      }),
    )
    ctx.setBusy(false)
    ctx.setActiveRequestId(null)
    ctx.setCheckpoint({
      requestId: event.requestId,
      status: 'interrupted',
      updatedAt: new Date().toISOString(),
    })
  },

  done: (event, ctx) => {
    ctx.runStartedAt.current = null
    ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
    ctx.setMessages((prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const blocks = finishOpenThinking(ensureBlocks(m.blocks, m.text))
        return { ...m, blocks, text: textFromBlocks(blocks), streaming: false }
      }),
    )
    maybeGoalContinue(ctx)
    ctx.setBusy(false)
    ctx.setActiveRequestId(null)
    ctx.setCheckpoint(null)
    ctx.bumpSessionList()
  },

  error: (event, ctx) => {
    ctx.runStartedAt.current = null
    ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
    ctx.setMessages((prev) =>
      prev.map((m) =>
        m.requestId === event.requestId
          ? { ...m, text: m.text + `\n\n**[错误]** ${event.message}`, streaming: false }
          : m,
      ),
    )
    ctx.setBusy(false)
    ctx.setActiveRequestId(null)
    ctx.setCheckpoint(null)
  },
}

function maybeGoalContinue(ctx: ChatStreamCtx): void {
  const goal = readGoal()
  const maxGoalContinues = 15
  if (
    !goal?.active ||
    goal.paused ||
    ctx.goalContinueRef.current ||
    ctx.goalContinueCountRef.current >= maxGoalContinues
  ) {
    return
  }
  ctx.goalContinueRef.current = true
  ctx.goalContinueCountRef.current += 1
  log.info('goal auto-continue', {
    objective: goal.objective.slice(0, 60),
    n: ctx.goalContinueCountRef.current,
  })
  window.setTimeout(() => {
    ctx.goalContinueRef.current = false
    ctx.sendRun({
      prompt: goalContinuationPrompt(goal.objective),
      displayText: `/goal 续跑`,
      slashMeta: { command: 'goal', autoContinue: true },
    })
  }, 400)
}

export function dispatchChatStreamEvent(event: AgentStreamEvent, ctx: ChatStreamCtx): void {
  const handler = handlers[event.type] as
    ((e: AgentStreamEvent, c: ChatStreamCtx) => void) | undefined
  handler?.(event, ctx)
}

export function messagesFromSession(list: SessionMessage[]): ChatUiMessage[] {
  // 历史污染：旧版 workflow Agent 节点曾把 [workflow:runId] … 写入 UI memory
  return list
    .filter((m) => !(m.role === 'user' && /^\[workflow:[^\]]+\]/.test(m.text)))
    .map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      requestId: null,
      streaming: false,
      attachments: m.attachments,
      blocks: assistantBlocksFromSession(m),
    }))
}
