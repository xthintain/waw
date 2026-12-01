import { toolCapability } from './tool-catalog'
// Chat 流事件分发：按 event.type 路由，避免 ChatPage 内长 if 链。
import type { Dispatch, SetStateAction } from 'react'
import type {
  AgentStreamEvent,
  CallToolResult,
  CheckpointSummary,
  SessionAssistantBlock,
  SessionMessage,
  SessionRuntimeMeta,
} from '@waw/shared-types'
import {
  appendAssistantThinking,
  appendAssistantToken,
  appendAssistantToolCall,
  assistantBlocksFromSession,
  closeStaleTurnBlocks,
  ensureBlocks,
  finishAssistantTool,
  finalizeTurnBlocks,
  retractAssistantOutput,
  textFromBlocks,
  type AssistantBlock,
} from './assistant-blocks'
import { syncGoalFromServer } from './slash/goal-store'
import { syncPlanFromServer } from './slash/plan-store'
import type { ChatRunStatus } from './chat-run-status'
import type { ChatUiMessage } from './chat-ui-message'
export type { ChatUiMessage } from './chat-ui-message'

import { createLogger } from '../shared/logger'
import { useWorkflowRunStore } from '../stores/workflow-run.store'
import {
  bindRequestToSession,
  clearLiveRequest,
  dropSessionSnapshot,
  peekSessionSnapshot,
  routeStreamTarget,
  sessionIdForRequest,
  updateCachedMessages,
} from './live-run-registry'
import { useLiveRunsStore } from '../stores/live-runs.store'
import {
  elapsedMsFromStartedAt,
  firstPositive,
  parseStartedAtMs,
  resolveContextLimit,
} from './chat-run-clock'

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
  if (!meta?.tool || !toolCapability(meta.tool).isWorkflowRun) return
  const discovered = discoverWorkflowRunFromToolResult(
    event.result,
    meta.sessionId ?? ctx.sessionIdRef.current,
  )
  if (!discovered) return
  useWorkflowRunStore.getState().setActiveRunId(discovered.sessionId, discovered.runId)
}

export interface ChatStreamCtx {
  sessionIdRef: { current: string | null }
  runStartedAt: { current: number | null }
  llm: {
    selected?: { model: { contextTokens?: number; compressThresholdTokens?: number } } | null
    applySessionMeta: (meta?: SessionRuntimeMeta, sessionId?: string) => void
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
  /** sync 时本会话已无 awaiting_hitl：清掉同会话残留弹窗 */
  clearPendingHitlForSession?: (sessionId: string) => void
  /** hitl_resolved：按 callId 收起 */
  clearPendingHitlByCallId?: (callId: string) => void
  applySessionMessages: (list: SessionMessage[]) => void
  onRemoteMeta?: (remoteTargetId: string | null, remoteLabel?: string) => void
  setHistoryMeta?: (meta: {
    hasMoreOlder?: boolean
    historyLoading?: boolean
    totalCount?: number | null
  }) => void
  prependSessionMessages?: (list: SessionMessage[]) => void
  /** 当前会话是否仍有本地流式续跑（切回时避免 memory_sync 覆盖） */
  hasLiveStreaming?: (sessionId: string) => boolean
  /** run_started 时绑定 request→发起时的会话（切走后 sessionIdRef 已变） */
  noteRunStarted?: (requestId: string) => void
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

/** 按 request 所属会话更新可见画布或后台缓存 */
function applyMessagesForRequest(
  ctx: ChatStreamCtx,
  requestId: string,
  updater: (prev: ChatUiMessage[]) => ChatUiMessage[],
): 'visible' | 'cache' {
  const route = routeStreamTarget(requestId, ctx.sessionIdRef.current)
  if (route.mode === 'cache') {
    updateCachedMessages(route.sessionId, updater)
    return 'cache'
  }
  ctx.setMessages(updater)
  return 'visible'
}

function isVisibleRequest(ctx: ChatStreamCtx, requestId: string): boolean {
  return routeStreamTarget(requestId, ctx.sessionIdRef.current).mode === 'visible'
}

const toolCallByName: Record<
  string,
  (event: Extract<AgentStreamEvent, { type: 'tool_call' }>, ctx: ChatStreamCtx) => void
> = {
  session: (event, ctx) => {
    const args = event.args as { sessionId?: string }
    if (args.sessionId) {
      bindRequestToSession(event.requestId, args.sessionId)
      const visible = ctx.sessionIdRef.current
      // 仅当仍停在 new / 本会话时推进可见会话；用户已切走则不抢焦点
      if (!visible || visible === 'new' || visible === args.sessionId) {
        ctx.sessionIdRef.current = args.sessionId
        ctx.setActiveSessionId(args.sessionId)
        ctx.bumpSessionList()
        ctx.setMessages((prev) =>
          prev.map((m) =>
            m.requestId === null && m.streaming ? { ...m, requestId: event.requestId } : m,
          ),
        )
        ctx.setActiveRequestId(event.requestId)
        ctx.setCheckpoint(null)
      } else {
        updateCachedMessages(args.sessionId, (prev) =>
          prev.map((m) =>
            m.requestId === null && m.streaming ? { ...m, requestId: event.requestId } : m,
          ),
        )
      }
      return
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
  applyMessagesForRequest(ctx, event.requestId, (prev) =>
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
    syncGoalFromServer(event.sessionId, event.goal)
    syncPlanFromServer(event.sessionId, event.plan)
    // 全局运行态：以服务端 activeRun 为准重建（重连/切回时恢复运行指示）
    if (event.activeRun?.requestId) {
      useLiveRunsStore
        .getState()
        .markRunning(event.sessionId, event.activeRun.requestId, event.activeRun.startedAt)
    } else if (useLiveRunsStore.getState().stateFor(event.sessionId) === 'running') {
      // 本地仍标记 running 但服务端已无 activeRun → 意外中断（红），非正常结束（灰）
      useLiveRunsStore.getState().markFinished(event.sessionId, { interrupted: true })
    } else {
      useLiveRunsStore.getState().markFinished(event.sessionId)
    }
    // 仅当本地仍在流式且服务端确认 activeRun 时保留画布；否则以服务端为准
    // （长时间离开后本地 busy/streaming 易陈旧，若仍跳过 apply 会空画布/不加载）
    const localLive = ctx.hasLiveStreaming?.(event.sessionId) ?? false
    const serverLive = Boolean(event.activeRun?.requestId)
    const keepLocalStream = localLive && serverLive
    if (!keepLocalStream) {
      ctx.applySessionMessages(event.messages)
      dropSessionSnapshot(event.sessionId)
      if (localLive && !serverLive) {
        ctx.setBusy(false)
        ctx.setActiveRequestId(null)
        ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
      }
    }
    ctx.setHistoryMeta?.({
      hasMoreOlder: event.hasMoreOlder ?? false,
      historyLoading: false,
      totalCount: event.totalCount ?? event.messages.length,
    })
    ctx.setSessionLoading(false)
    if (!keepLocalStream) {
      ctx.setCheckpoint(event.checkpoint)
    }
    ctx.llm.applySessionMeta(event.sessionMeta, event.sessionId)
    {
      const meta = event.sessionMeta
      const live = event.activeRun
      const modelLimit = ctx.llm.selected?.model.contextTokens
      const modelThreshold = ctx.llm.selected?.model.compressThresholdTokens
      // 刷新/重连：服务端 sessionMeta 与 GET /context 同源。不得用本地 128k 占位压过 Hub 窗口。
      const limitTokens = resolveContextLimit(meta?.limitTokens, modelLimit)
      const thresholdTokens = resolveContextLimit(
        meta?.thresholdTokens,
        modelThreshold,
        Math.floor(limitTokens * 0.8),
      )
      const startedMs = parseStartedAtMs(live?.startedAt)
      if (live?.requestId && startedMs != null) {
        ctx.runStartedAt.current = startedMs
      } else if (!live?.requestId) {
        ctx.runStartedAt.current = null
      }
      ctx.setRunStatus((s) => {
        const next: ChatRunStatus = {
          usedTokens: meta?.usedTokens ?? s?.usedTokens ?? 0,
          limitTokens,
          thresholdTokens,
          compressed: meta?.compressed ?? s?.compressed ?? false,
          compressing: meta?.compressing ?? s?.compressing ?? false,
          // 重连后没有正在等待的压缩可观察：阻塞是服务端同步等待，事件投完之后才续。
          blocking: false,
          elapsedMs: live?.requestId
            ? startedMs != null
              ? Math.max(0, Date.now() - startedMs)
              : (s?.elapsedMs ?? 0)
            : 0,
          running: Boolean(live?.requestId),
          gitBranch: meta?.gitBranch ?? s?.gitBranch,
          gitRemote: meta?.gitRemote ?? s?.gitRemote,
          remoteLabel: meta?.remoteLabel ?? s?.remoteLabel,
          remoteStatus: meta?.remoteStatus ?? s?.remoteStatus,
          workspaceName: meta?.workspaceName ?? s?.workspaceName,
          primaryRoot: meta?.primaryRoot ?? s?.primaryRoot,
          writableRoots: meta?.writableRoots ?? s?.writableRoots,
        }
        useLiveRunsStore.getState().setContext(event.sessionId, next)
        return next
      })
      ctx.onRemoteMeta?.(meta?.remoteTargetId ?? null, meta?.remoteLabel)
    }
    if (event.checkpoint?.status === 'awaiting_hitl' && event.checkpoint.pendingHitl) {
      ctx.setPendingHtl({
        ...event.checkpoint.pendingHitl,
        sessionId: event.checkpoint.pendingHitl.sessionId ?? event.sessionId,
      })
    } else {
      ctx.clearPendingHitlForSession?.(event.sessionId)
    }
    // 服务端后台续跑：重连后必须恢复 busy + requestId，否则中断按钮会因无 requestId 被禁用
    if (event.activeRun?.requestId) {
      const rid = event.activeRun.requestId
      ctx.noteRunStarted?.(rid)
      ctx.setActiveRequestId(rid)
      ctx.setBusy(true)
      if (!keepLocalStream) {
        ctx.setMessages((prev) => applyActiveRunSnapshot(prev, event.activeRun!))
      }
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
    ctx.noteRunStarted?.(event.requestId)
    // 全局运行态 + 上下文状态：按事件自带的 sessionId 隔离存储（不依赖请求绑定反查）
    const runSid = event.sessionId || ctx.sessionIdRef.current
    if (runSid && runSid !== 'new') {
      useLiveRunsStore.getState().markRunning(runSid, event.requestId, event.startedAt)
      const prevCtx = useLiveRunsStore.getState().getContext(runSid)
      // 冻结本轮窗口：服务端 run_started 优先于本地 prevCtx（prevCtx 常是 128k 占位）。
      // 之后 context_stats 只刷新 usedTokens；改 Hub 窗口需新开对话才生效。
      const limitTokens = resolveContextLimit(
        event.limitTokens,
        ctx.llm.selected?.model.contextTokens,
        prevCtx?.limitTokens,
      )
      const thresholdTokens = resolveContextLimit(
        event.thresholdTokens,
        ctx.llm.selected?.model.compressThresholdTokens,
        prevCtx?.thresholdTokens,
        Math.floor(limitTokens * 0.8),
      )
      const status: ChatRunStatus = {
        usedTokens: prevCtx?.usedTokens ?? 0,
        limitTokens,
        thresholdTokens,
        compressed: prevCtx?.compressed ?? false,
        elapsedMs: elapsedMsFromStartedAt(event.startedAt),
        running: true,
        gitBranch: prevCtx?.gitBranch,
        gitRemote: prevCtx?.gitRemote,
        remoteLabel: prevCtx?.remoteLabel,
        remoteStatus: prevCtx?.remoteStatus,
        workspaceName: prevCtx?.workspaceName,
        primaryRoot: prevCtx?.primaryRoot,
        writableRoots: prevCtx?.writableRoots,
      }
      useLiveRunsStore.getState().setContext(runSid, status)
    }
    if (!isVisibleRequest(ctx, event.requestId)) return
    const startedMs = parseStartedAtMs(event.startedAt)
    ctx.runStartedAt.current = startedMs
    ctx.setRunStatus(runSid ? (useLiveRunsStore.getState().getContext(runSid) ?? null) : null)
    ctx.setActiveRequestId(event.requestId)
  },

  context_stats: (event, ctx) => {
    // 按 sessionId 隔离：更新对应会话的上下文状态栏（含后台会话）
    const statSid = event.sessionId || ctx.sessionIdRef.current
    const store = useLiveRunsStore.getState()
    // 始终以函数式更新，保证「run 进行中 limit/threshold 保持 run 开始快照」语义
    const compute = (s: ChatRunStatus | null): ChatRunStatus | null => {
      // 尚无本地快照时用本条 context_stats 初始化，避免第一帧被丢掉后一直停在 128k 占位
      if (!s) {
        return {
          usedTokens: event.usedTokens,
          limitTokens: event.limitTokens,
          thresholdTokens: event.thresholdTokens,
          compressed: event.compressed,
          compressing: event.compressing ?? false,
          blocking: event.blocking ?? false,
          elapsedMs: 0,
          running: true,
        }
      }
      return {
        ...s,
        usedTokens: event.usedTokens,
        // 已有本轮冻结值则保持；0/缺省才补服务端值（不把 128k 占位永远压过 Hub 1M——
        // 占位覆盖已在 run_started 改为 event.limitTokens 优先）
        limitTokens: firstPositive(s.limitTokens) ?? event.limitTokens,
        thresholdTokens: firstPositive(s.thresholdTokens) ?? event.thresholdTokens,
        compressed: s.compressed ?? event.compressed,
        compressing: event.compressing ?? s.compressing ?? false,
        blocking: event.blocking ?? s.blocking ?? false,
        running: s.running ?? true,
      }
    }
    const visible = isVisibleRequest(ctx, event.requestId)
    // 可见性守卫：后台会话的 context_stats 只写其全局 store 缓存，不覆盖当前可见条
    if (visible) {
      ctx.setRunStatus(compute)
    }
    if (statSid && statSid !== 'new') {
      // 写回该会话上下文状态（后台也同步到全局 store，供切回恢复）
      const next = compute(store.getContext(statSid))
      if (next) store.setContext(statSid, next)
    }
  },

  run_timing: (event, ctx) => {
    if (!isVisibleRequest(ctx, event.requestId)) return
    // 权威耗时：整轮 run（含多轮 tool）；run 结束后以服务端为准校准
    const statSid = ctx.sessionIdRef.current
    ctx.setRunStatus((s) => {
      if (!s) return s
      if (s.running) return s
      const next = { ...s, elapsedMs: event.elapsedMs }
      if (statSid) useLiveRunsStore.getState().patchContext(statSid, { elapsedMs: event.elapsedMs })
      return next
    })
  },

  queued: (_event) => {
    // 排队已确认（本地已回显「已加入运行队列」）；无需额外 UI
  },

  notice: (event, ctx) => {
    // 机制主动停下的说明（如计划未完成但模型连续只输出文字）。用 system 气泡
    // 承载，和「已加入运行队列」同一视觉层级；不是模型输出，也不进持久化。
    const message: ChatUiMessage = {
      id: `notice:${event.requestId ?? event.sessionId}:${Date.now()}`,
      role: 'system',
      text: event.message,
      requestId: null,
      streaming: false,
    }
    if (event.sessionId === ctx.sessionIdRef.current) {
      ctx.setMessages((prev) => [...prev, message])
      return
    }
    // 用户停在空白/新会话时不要污染当前画布；后台会话则写回缓存，切回可见。
    if (!ctx.sessionIdRef.current || ctx.sessionIdRef.current === 'new') return
    updateCachedMessages(event.sessionId, (prev) => [...prev, message])
  },

  run_ended: (event, ctx) => {
    // 服务端主动广播（对话主动触发）：带 sessionId，无条件转换该会话运行态并收尾
    const store = useLiveRunsStore.getState()
    store.markFinished(event.sessionId, { interrupted: event.outcome === 'interrupted' })
    store.clearContext(event.sessionId)
    // 收尾 running 工具块：既作用于可见画布（当前会话所有消息，不依赖 requestId 匹配——
    // 断开期间 requestId 可能未绑定），也作用于该会话缓存。否则 WS 断开期间 done 事件丢失时，
    // 只剩 run_ended，可见画布的工具卡会永久显示「运行中」。
    const runSid = event.sessionId || ctx.sessionIdRef.current
    if (runSid && (ctx.sessionIdRef.current === runSid || !ctx.sessionIdRef.current)) {
      ctx.setMessages((prev) =>
        prev.map((m) => {
          if (m.role !== 'assistant' || (!m.streaming && !m.blocks)) return m
          const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
          return { ...m, blocks, text: textFromBlocks(blocks), streaming: false }
        }),
      )
    }
    // 缓存侧：同样按会话收尾该会话全部消息的工具卡与思考计时
    if (runSid) {
      const snap = peekSessionSnapshot(runSid)
      if (snap) {
        updateCachedMessages(runSid, (prev) =>
          prev.map((m) => {
            if (!m.streaming && !m.blocks) return m
            const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
            return { ...m, blocks, text: textFromBlocks(blocks), streaming: false }
          }),
        )
      }
    }
    clearLiveRequest(event.requestId)
  },

  goal_updated: (event) => {
    syncGoalFromServer(event.sessionId, event.goal)
  },

  plan_updated: (event, ctx) => {
    if (ctx.sessionIdRef.current && event.sessionId !== ctx.sessionIdRef.current) return
    syncPlanFromServer(event.sessionId, event.plan)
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
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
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
      sessionId: event.sessionId ?? ctx.sessionIdRef.current ?? undefined,
      kind: event.kind,
      options: event.options,
      shell: event.shell,
      workspace: event.workspace,
      plan: event.plan,
      present: event.present,
    })
  },

  hitl_resolved: (event, ctx) => {
    ctx.clearPendingHitlByCallId?.(event.callId)
  },

  token: (event, ctx) => {
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
      patchStreamingMessage(prev, event.requestId, (m) => {
        if (!m.streaming) return m
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = appendAssistantToken(base, event.text)
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  retract: (event, ctx) => {
    // 服务端要重发这次模型请求：先把失败那次已经流到气泡里的内容撤掉，重试的
    // token 才不会接在半截答案后面。
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
      patchStreamingMessage(prev, event.requestId, (m) => {
        if (!m.streaming) return m
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = retractAssistantOutput(base, {
          ...(event.dropTextChars ? { text: event.dropTextChars } : {}),
          ...(event.dropThinkingChars ? { thinking: event.dropThinkingChars } : {}),
        })
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  thinking: (event, ctx) => {
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
      patchStreamingMessage(prev, event.requestId, (m) => {
        // 对话已打断/结束：不再新开思考块，计时跟这一轮 streaming 走
        if (!m.streaming) return m
        const base = ensureBlocks(m.blocks, m.text)
        const blocks = appendAssistantThinking(base, event.text)
        return { ...m, blocks, text: textFromBlocks(blocks) }
      }),
    )
  },

  interrupted: (event, ctx) => {
    const visible = isVisibleRequest(ctx, event.requestId)
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
        return {
          ...m,
          blocks,
          text: `${textFromBlocks(blocks)}\n\n*[已中断 · ${event.reason}]*`,
          streaming: false,
        }
      }),
    )
    clearLiveRequest(event.requestId)
    const doneSid = sessionIdForRequest(event.requestId)
    if (doneSid) useLiveRunsStore.getState().markFinished(doneSid, { interrupted: true })
    if (!visible) return
    ctx.runStartedAt.current = null
    ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
    ctx.setBusy(false)
    ctx.setActiveRequestId(null)
    ctx.setCheckpoint({
      requestId: event.requestId,
      status: 'interrupted',
      updatedAt: new Date().toISOString(),
    })
  },

  done: (event, ctx) => {
    const visible = isVisibleRequest(ctx, event.requestId)
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
        return { ...m, blocks, text: textFromBlocks(blocks), streaming: false }
      }),
    )
    clearLiveRequest(event.requestId)
    const doneSid = sessionIdForRequest(event.requestId)
    if (doneSid) useLiveRunsStore.getState().markFinished(doneSid)
    if (!visible) {
      ctx.bumpSessionList()
      return
    }
    ctx.runStartedAt.current = null
    ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
    ctx.setBusy(false)
    ctx.setActiveRequestId(null)
    ctx.setCheckpoint(null)
    ctx.bumpSessionList()
  },

  error: (event, ctx) => {
    const visible = isVisibleRequest(ctx, event.requestId)
    applyMessagesForRequest(ctx, event.requestId, (prev) =>
      prev.map((m) => {
        if (m.requestId !== event.requestId) return m
        const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
        return {
          ...m,
          blocks,
          text: `${textFromBlocks(blocks)}\n\n**[错误]** ${event.message}`,
          streaming: false,
        }
      }),
    )
    clearLiveRequest(event.requestId)
    const errSid = sessionIdForRequest(event.requestId)
    if (errSid) useLiveRunsStore.getState().markFinished(errSid, { interrupted: true })
    if (!visible) return
    ctx.runStartedAt.current = null
    ctx.setRunStatus((s) => (s ? { ...s, running: false } : s))
    ctx.setBusy(false)
    ctx.setActiveRequestId(null)
    ctx.setCheckpoint(null)
  },

  session_updated: (_event, ctx) => {
    ctx.bumpSessionList()
  },

  /** workflow run 状态变更主动推送：驱动 run rail 终态收尾（替代 800ms 轮询） */
  workflow_run_updated: (event, _ctx) => {
    const e = event as {
      sessionId: string
      runId: string
      status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
    }
    useWorkflowRunStore.getState().applyRunUpdate(e.runId, e.status)
  },
}

export function dispatchChatStreamEvent(event: AgentStreamEvent, ctx: ChatStreamCtx): void {
  const handler = handlers[event.type] as
    ((e: AgentStreamEvent, c: ChatStreamCtx) => void) | undefined
  handler?.(event, ctx)
}

/** 与 agent-service `inProgressUiMessageId` 对齐：重连后识别半截助手草稿 */
export function inProgressUiMessageId(requestId: string): string {
  return `in-progress:${requestId}`
}

export function applyActiveRunSnapshot(
  prev: ChatUiMessage[],
  active: { requestId: string; text?: string; blocks?: SessionAssistantBlock[] },
): ChatUiMessage[] {
  const rid = active.requestId
  const draftId = inProgressUiMessageId(rid)
  const snapshot = activeRunPartialToUi(active)
  const idx = prev.findIndex(
    (m) => m.id === draftId || m.requestId === rid || (m.role === 'assistant' && m.streaming),
  )
  if (idx >= 0) {
    const m = prev[idx]!
    const next = prev.slice()
    next[idx] = {
      ...m,
      requestId: rid,
      streaming: true,
      text: snapshot.text || m.text,
      blocks: snapshot.blocks.length ? snapshot.blocks : m.blocks,
    }
    return next
  }
  return [
    ...prev,
    {
      id: draftId,
      role: 'assistant',
      text: snapshot.text,
      requestId: rid,
      streaming: true,
      blocks: snapshot.blocks,
    },
  ]
}

function activeRunPartialToUi(active: { text?: string; blocks?: SessionAssistantBlock[] }): {
  text: string
  blocks: AssistantBlock[]
} {
  const blocks =
    assistantBlocksFromSession({
      role: 'assistant',
      text: active.text ?? '',
      blocks: active.blocks,
    }) ?? []
  return { text: active.text || textFromBlocks(blocks), blocks }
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
      // 服务端加载的消息一律先定稿：残留草稿里 status=streaming 的思考块 / running 工具块
      // 若原样渲染，前端会按 startedAt 持续显示「思考中」并计时（异常终止/重启遗留）。
      blocks: (() => {
        const blocks = assistantBlocksFromSession(m)
        return blocks ? closeStaleTurnBlocks(blocks) : blocks
      })(),
    }))
}
