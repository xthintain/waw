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
import { syncGoalFromServer } from './slash/goal-store'
import { syncPlanFromServer } from './slash/plan-store'
import type { ChatRunStatus } from '../components/chat/ChatStatusBar'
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
  applySessionMessages: (list: SessionMessage[]) => void
  onRemoteMeta?: (remoteTargetId: string | null, remoteLabel?: string) => void
  setHistoryMeta?: (meta: {
    hasMoreOlder?: boolean
    historyLoading?: boolean
    totalCount?: number | null
  }) => void
  prependSessionMessages?: (list: SessionMessage[]) => void
}

type HandlerMap = {
  [K in AgentStreamEvent['type']]?: (
    event: Extract<AgentStreamEvent, { type: K }>,
    ctx: ChatStreamCtx,
  ) => void
}

/** 只更新命中 requestId 的一条，避免整表 map 无命中时仍换引用。 */
function patchStreamingMessage(
  prev: ChatUiMessage[],
  requestId: string,
  patch: (m: ChatUiMessage) => ChatUiMessage,
): ChatUiMessage[] {
  const idx = prev.findIndex((m) => m.requestId === requestId)
  if (idx < 0) return prev
  const nextMsg = patch(prev[idx]!)
  if (nextMsg === prev[idx]) return prev
  const next = prev.slice()
  next[idx] = nextMsg
  return next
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
    patchStreamingMessage(prev, event.requestId, (m) => {
      if (!m.streaming) return m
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
    syncGoalFromServer(event.goal)
    syncPlanFromServer(event.plan)
    ctx.applySessionMessages(event.messages)
    ctx.setHistoryMeta?.({
      hasMoreOlder: event.hasMoreOlder ?? false,
      historyLoading: false,
      totalCount: event.totalCount ?? event.messages.length,
    })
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
        compressed: meta?.compressed ?? s?.compressed ?? false,
        elapsedMs: s?.running ? (s.elapsedMs ?? 0) : 0,
        running: s?.running ?? false,
        gitBranch: meta?.gitBranch ?? s?.gitBranch,
        gitRemote: meta?.gitRemote ?? s?.gitRemote,
        remoteLabel: meta?.remoteLabel ?? s?.remoteLabel,
        remoteStatus: meta?.remoteStatus ?? s?.remoteStatus,
        workspaceName: meta?.workspaceName ?? s?.workspaceName,
        primaryRoot: meta?.primaryRoot ?? s?.primaryRoot,
        writableRoots: meta?.writableRoots ?? s?.writableRoots,
      }))
      ctx.onRemoteMeta?.(meta?.remoteTargetId ?? null, meta?.remoteLabel)
    }
    if (event.checkpoint?.status === 'awaiting_hitl' && event.checkpoint.pendingHitl) {
      ctx.setPendingHtl(event.checkpoint.pendingHitl)
    }
  },

  history_page: (event, ctx) => {
    const expected = ctx.sessionIdRef.current
    if (!expected || expected === 'new' || event.sessionId !== expected) {
      ctx.setHistoryMeta?.({ historyLoading: false })
      return
    }
    ctx.prependSessionMessages?.(event.messages)
    ctx.setHistoryMeta?.({
      hasMoreOlder: event.hasMoreOlder,
      historyLoading: false,
    })
  },

  run_started: (event, ctx) => {
    ctx.runStartedAt.current = Date.parse(event.startedAt)
    ctx.setRunStatus((s) => ({
      usedTokens: s?.usedTokens ?? 0,
      limitTokens: s?.limitTokens ?? ctx.llm.selected?.model.contextTokens ?? 128000,
      thresholdTokens:
        s?.thresholdTokens ??
        ctx.llm.selected?.model.compressThresholdTokens ??
        Math.floor((s?.limitTokens ?? ctx.llm.selected?.model.contextTokens ?? 128000) * 0.8),
      compressed: s?.compressed ?? false,
      elapsedMs: 0,
      running: true,
      gitBranch: s?.gitBranch,
      gitRemote: s?.gitRemote,
      remoteLabel: s?.remoteLabel,
      remoteStatus: s?.remoteStatus,
    }))
  },

  context_stats: (event, ctx) => {
    ctx.setRunStatus((s) => ({
      usedTokens: event.usedTokens,
      // run 进行中：limit/threshold/compressed 保持 run 开始时快照；结束后才采纳重算结果
      limitTokens: s?.running ? (s.limitTokens ?? event.limitTokens) : event.limitTokens,
      thresholdTokens: s?.running
        ? (s.thresholdTokens ?? event.thresholdTokens)
        : event.thresholdTokens,
      compressed: s?.running ? (s.compressed ?? event.compressed) : event.compressed,
      elapsedMs: s?.elapsedMs ?? 0,
      running: s?.running ?? true,
      gitBranch: s?.gitBranch,
      gitRemote: s?.gitRemote,
      remoteLabel: s?.remoteLabel,
      remoteStatus: s?.remoteStatus,
    }))
  },

  run_timing: (event, ctx) => {
    // 权威耗时：整轮 run（含多轮 tool）；run 结束后以服务端为准校准
    ctx.setRunStatus((s) => {
      if (!s) return s
      if (s.running) return s
      return { ...s, elapsedMs: event.elapsedMs }
    })
  },

  goal_updated: (event, ctx) => {
    if (ctx.sessionIdRef.current && event.sessionId !== ctx.sessionIdRef.current) return
    syncGoalFromServer(event.goal)
  },

  plan_updated: (event, ctx) => {
    if (ctx.sessionIdRef.current && event.sessionId !== ctx.sessionIdRef.current) return
    syncPlanFromServer(event.plan)
  },

  goal_iteration: (_event, _ctx) => {
    // 续跑在服务端同一 requestId 内完成；前端保持 assistant 气泡 streaming，无需额外 UI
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
      patchStreamingMessage(prev, event.requestId, (m) => {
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
      workspace: event.workspace,
    })
  },

  token: (event, ctx) => {
    ctx.setMessages((prev) =>
      patchStreamingMessage(prev, event.requestId, (m) => {
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = appendAssistantToken(base, event.text)
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  thinking: (event, ctx) => {
    ctx.setMessages((prev) =>
      patchStreamingMessage(prev, event.requestId, (m) => {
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

  session_updated: (_event, ctx) => {
    ctx.bumpSessionList()
  },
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
