// 会话/WS/发送：工作区 ChatPage 与节点对话页共用，避免两套状态机。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  AgentStreamEvent,
  Attachment,
  AttachmentRef,
  CheckpointSummary,
  SessionMessage,
  SessionPlan,
  WorkflowRunSummary,
} from '@waw/shared-types'
import { useChatLlmControls } from '../components/chat/ChatModelControls'
import type { ChatSubmitPayload } from '../components/chat/ChatInput'
import type { ChatRunStatus } from '../components/chat/ChatStatusBar'
import { pluginHubApi, sessionsApi } from '../services/api'
import { getAgentWs, type AgentWsClient } from '../services/agent-ws'
import { randomUUID } from '../shared/random-id'
import {
  createAssistantBlocks,
  ensureBlocks,
  finalizeTurnBlocks,
  textFromBlocks,
} from '../lib/assistant-blocks'
import { formatGoalStatusMessage, syncGoalFromServer } from '../lib/slash/goal-store'
import {
  acknowledgePlanSendConfirm,
  clearPlanSendAck,
  formatPlanStatusMessage,
  hasAcknowledgedPlanSendConfirm,
  isPlanActiveForSendConfirm,
  readPlan,
  syncPlanFromServer,
} from '../lib/slash/plan-store'
import {
  bindRunClock,
  elapsedMsFromStartedAt,
  mergeContextGetIntoStatus,
} from '../lib/chat-run-clock'
import {
  dispatchChatStreamEvent,
  messagesFromSession,
  type ChatStreamCtx,
  type ChatUiMessage,
} from '../lib/chat-stream-dispatch'
import { workflowResultBlockFromRun } from '../hooks/useSessionWorkflowRun'
import { uploadFile, type UploadProgress } from '../services/upload'
import { useAuthStore } from '../stores/auth.store'
import { createLogger } from '../shared/logger'
import { readPersistedSessionId, useUiStore } from '../stores/ui.store'
import { useLiveRunsStore } from '../stores/live-runs.store'
import { useChatMessages } from '../stores/chat-messages.store'
import {
  bindRequestToSession,
  dropSessionSnapshot,
  peekSessionSnapshot,
  stashSessionSnapshot,
  takeSessionSnapshot,
} from '../lib/live-run-registry'

const log = createLogger('useAgentChatSession')

type ChatMessage = ChatUiMessage

export function useAgentChatSession() {
  const token = useAuthStore((s) => s.token)
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const ensureFreshAccessToken = useAuthStore((s) => s.ensureFreshAccessToken)
  const refreshSession = useAuthStore((s) => s.refreshSession)
  const selectedAgentId = useUiStore((s) => s.selectedAgentId)
  const sessionSwitchNonce = useUiStore((s) => s.sessionSwitchNonce)
  const setActiveSessionId = useUiStore((s) => s.setActiveSessionId)
  const bumpSessionList = useUiStore((s) => s.bumpSessionList)
  const bumpPluginHub = useUiStore((s) => s.bumpPluginHub)
  const pluginHubEpoch = useUiStore((s) => s.pluginHubEpoch)
  const setView = useUiStore((s) => s.setView)
  const activeSessionId = useUiStore((s) => s.activeSessionId)

  const sessionIdRef = useRef<string | null>(readPersistedSessionId())
  const pendingGoalStatusRef = useRef(false)
  const pendingPlanStatusRef = useRef(false)
  /** sendRun 时的会话，供 run_started 绑定（防止已切走时绑错） */
  const pendingRunSessionRef = useRef<string | null>(null)
  const llm = useChatLlmControls(activeSessionId ?? sessionIdRef.current)

  const [slashResources, setSlashResources] = useState<
    import('../lib/slash/types').SlashResourceItem[]
  >([])

  // messages 移入独立 store：token 流式只重渲染 ChatCanvas，不带动 ChatPage 其它 UI
  const setMessages = useChatMessages((s) => s.setMessages)
  const resetMessages = useChatMessages((s) => s.reset)
  const replaceMessages = useChatMessages((s) => s.replaceMessages)
  const prependMessages = useChatMessages((s) => s.prependMessages)
  const setHistoryMeta = useChatMessages((s) => s.setHistoryMeta)
  const chatMessages = useChatMessages((s) => s.messages)
  const canRegenerate = chatMessages.some((m) => m.role === 'user')
  const [sessionLoading, setSessionLoading] = useState(() => {
    const id = readPersistedSessionId()
    return Boolean(id && id !== 'new')
  })
  const [runStatus, setRunStatus] = useState<ChatRunStatus | null>(null)
  const [boundRemoteTargetId, setBoundRemoteTargetId] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [connError, setConnError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const busyRef = useRef(false)
  const activeRequestIdRef = useRef<string | null>(null)
  busyRef.current = busy
  activeRequestIdRef.current = activeRequestId
  // HITL 提问/审批仍走全局弹窗；ui::present 在聊天主栏 ChatMainStage 展示
  const [activePlan, setActivePlan] = useState<SessionPlan | null>(() =>
    readPlan(sessionIdRef.current),
  )
  const [planConfirmOpen, setPlanConfirmOpen] = useState(false)
  const planConfirmResolver = useRef<((ok: boolean) => void) | null>(null)
  const [checkpoint, setCheckpoint] = useState<CheckpointSummary | null>(null)
  const [pendingFiles, setPendingFiles] = useState<Attachment[]>([])
  const [uploadProg, setUploadProg] = useState<UploadProgress | null>(null)
  const wsRef = useRef<AgentWsClient | null>(null)
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const connectGen = useRef(0)
  const runStartedAt = useRef<number | null>(null)
  const onWorkflowTerminal = useCallback((run: WorkflowRunSummary) => {
    setMessages((prev) => {
      const id = `wf-result-${run.id}`
      if (prev.some((m) => m.id === id)) return prev
      const msg: ChatMessage = {
        id,
        role: 'assistant',
        text: '',
        requestId: null,
        streaming: false,
        blocks: [workflowResultBlockFromRun(run)],
      }
      return [...prev, msg]
    })
  }, [])

  useEffect(() => {
    if (!runStatus?.running) return
    const id = window.setInterval(() => {
      // 页面不可见时暂停高频 elapsed 刷新，避免后台持续重渲染拖累主线程
      if (document.visibilityState !== 'visible') return
      if (runStartedAt.current) {
        setRunStatus((s) => (s ? { ...s, elapsedMs: Date.now() - runStartedAt.current! } : s))
      }
    }, 500)
    return () => window.clearInterval(id)
  }, [runStatus?.running])

  const loadSlashResources = useCallback(async () => {
    try {
      const list = await pluginHubApi.list()
      setSlashResources(
        list.map((e) => {
          const cfg = e.config as { path?: string }
          return {
            id: e.id,
            name: e.name,
            kind: e.kind,
            description: e.description,
            path: e.kind === 'skill' && typeof cfg.path === 'string' ? cfg.path : undefined,
            loaded: Boolean(e.loaded) || e.status === 'connected',
            status: e.status,
            readonly: Boolean(e.readonly),
          }
        }),
      )
    } catch {
      // 忽略拉取失败
    }
  }, [])

  useEffect(() => {
    void loadSlashResources()
  }, [loadSlashResources])

  // 插件/工具集合变更（install/import/reload/load_tools 等）后自动刷新资源补全
  useEffect(() => {
    if (pluginHubEpoch === 0) return
    void loadSlashResources()
  }, [pluginHubEpoch, loadSlashResources])

  // WS 使用全局单例：SPA 切页不销毁连接，agent run 在服务端持续执行（切页后台续跑）。
  // ChatPage 只注册订阅，卸载时取消订阅但不断开连接。
  useEffect(() => {
    if (!token) {
      return
    }
    let active = true
    const gen = ++connectGen.current
    const ws = getAgentWs()
    wsRef.current = ws

    async function ensureConnected(): Promise<void> {
      if (!active || gen !== connectGen.current) return
      setConnError(null)
      let access: string
      try {
        access = (await ensureFreshAccessToken()) ?? token!
      } catch {
        if (active) setConnError('登录已过期，请重新登录')
        return
      }
      if (!active || gen !== connectGen.current) return
      log.info('mount, using global ws', { hasToken: true, sessionId: sessionIdRef.current })
      // 连接到全局单例（若未连接）
      ws.connect(access)
    }

    const handleOpen = (): void => {
      if (!active || gen !== connectGen.current) return
      setConnected(true)
      setConnError(null)
      if (sessionIdRef.current && sessionIdRef.current !== 'new') {
        ws.send({ type: 'sync', sessionId: sessionIdRef.current })
      }
    }
    const handleClose = (): void => {
      if (!active || gen !== connectGen.current) return
      setConnected(false)
      // 断线后尝试 refresh 再连（覆盖 access 过期被拒）——但注意勿因切页误触；由 App 根单例负责重连。
    }
    const unsubscribe = ws.subscribe({
      onEvent: (event) => {
        if (active) handleEvent(event)
      },
      onOpen: handleOpen,
      onClose: handleClose,
    })

    void ensureConnected()

    return () => {
      active = false
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
      // 仅取消订阅，不断开全局单例连接（保证后台续跑）
      unsubscribe()
      wsRef.current = null
    }
  }, [token, ensureFreshAccessToken, refreshSession])

  // 侧栏切换会话：缓存进行中的画布，切回可续看流式；不中断后端
  useLayoutEffect(() => {
    if (sessionSwitchNonce === 0) return
    const prevId = sessionIdRef.current
    const msgs = useChatMessages.getState().messages
    if (prevId && prevId !== 'new' && (busyRef.current || msgs.some((m) => m.streaming))) {
      stashSessionSnapshot(prevId, msgs, {
        requestId: activeRequestIdRef.current,
        busy: busyRef.current,
      })
    }
    const id = readPersistedSessionId()
    sessionIdRef.current = id
    // 会话隔离：切换会话时清空待上传附件，避免图片跨会话串扰
    setPendingFiles([])
    const cached = id ? takeSessionSnapshot(id) : null
    const liveCached =
      Boolean(cached) && Boolean(cached!.busy || cached!.messages.some((m) => m.streaming))
    // 会话隔离：切换会话时从全局 store 按 sessionId 恢复该会话的上下文状态栏（而非重置为 0）
    const liveRuns = useLiveRunsStore.getState()
    const ctxStatus = id ? liveRuns.getContext(id) : null
    const startedAt = id ? liveRuns.startedAtFor(id) : undefined
    bindRunClock(runStartedAt, startedAt)
    const elapsedMs = startedAt ? elapsedMsFromStartedAt(startedAt) : (ctxStatus?.elapsedMs ?? 0)
    if (liveCached && cached) {
      replaceMessages(cached.messages)
      setBusy(cached.busy)
      setActiveRequestId(cached.requestId)
      setCheckpoint(null)
      setRunStatus(
        ctxStatus
          ? {
              ...ctxStatus,
              running: cached.busy,
              elapsedMs: cached.busy ? elapsedMs : ctxStatus.elapsedMs,
            }
          : {
              usedTokens: 0,
              limitTokens: 0,
              thresholdTokens: 0,
              compressed: false,
              elapsedMs: cached.busy ? elapsedMs : 0,
              running: cached.busy,
            },
      )
      setSessionLoading(false)
    } else {
      // 非活跃缓存勿保留：否则 hasLiveStreaming 仍 peek 到陈旧 streaming，memory_sync 被跳过
      if (id) dropSessionSnapshot(id)
      resetMessages()
      setCheckpoint(null)
      setBusy(false)
      setActiveRequestId(null)
      useUiStore.getState().clearGlobalHitl()
      setRunStatus(ctxStatus ?? null)
      setSessionLoading(Boolean(id && id !== 'new'))
      // 软绑定修复：缓存缺失时主动查询服务端权威上下文统计，
      // 避免切换会话后展示上一会话的上下文（应先对话才有正确 tok）
      if (id && id !== 'new' && !ctxStatus) {
        void (async () => {
          try {
            const c = await sessionsApi.getContext(id)
            if (sessionIdRef.current !== id) return // 已再次切走，忽略过期结果
            setRunStatus((s) => {
              const st = mergeContextGetIntoStatus(s, c, runStartedAt)
              useLiveRunsStore.getState().setContext(id, st)
              return st
            })
          } catch {
            // 查询失败不阻断切换；保持占位（后续 run/context_stats 事件会刷新）
          }
        })()
      }
    }
  }, [sessionSwitchNonce, replaceMessages, resetMessages])

  // 切换后（或断线重连后）向当前会话发 sync；不断言清空，避免重连时闪空
  useEffect(() => {
    if (sessionSwitchNonce === 0) return
    const id = sessionIdRef.current
    // 会话切换：Plan 面板按该会话的缓存读取（多会话 plan 不串）
    setActivePlan(id && id !== 'new' ? readPlan(id) : null)
    const ws = wsRef.current ?? getAgentWs()
    if (id && id !== 'new' && (connected || ws.isConnected)) {
      if (!connected && ws.isConnected) setConnected(true)
      ws.send({ type: 'sync', sessionId: id })
    } else if (!id || id === 'new') {
      setSessionLoading(false)
    }
  }, [sessionSwitchNonce, connected])

  // 工作流页「运行」：会话就绪后自动发送填参 kickoff
  useEffect(() => {
    if (!connected || busy || sessionLoading) return
    const sid = activeSessionId ?? sessionIdRef.current
    if (!sid || sid === 'new') return
    const kick = useUiStore.getState().consumePendingKickoff(sid)
    if (!kick) return
    sendRun({
      prompt: kick.text,
      displayText: kick.text,
      slashMeta: { command: 'workflow_launch' },
    })
    // sendRun 依赖当轮闭包即可；仅在会话/连接态变化时触发
  }, [connected, busy, sessionLoading, activeSessionId, sessionSwitchNonce])

  function applySessionMessages(list: SessionMessage[]): void {
    replaceMessages(messagesFromSession(list))
  }

  function prependSessionMessages(list: SessionMessage[]): void {
    prependMessages(messagesFromSession(list))
  }

  function loadOlderHistory(): void {
    const sid = sessionIdRef.current
    const oldest = useChatMessages.getState().messages[0]
    if (!sid || sid === 'new' || !oldest || !wsRef.current) return
    if (useChatMessages.getState().historyLoading) return
    if (!useChatMessages.getState().hasMoreOlder) return
    setHistoryMeta({ historyLoading: true })
    wsRef.current.send({
      type: 'history_load',
      sessionId: sid,
      beforeMessageId: oldest.id,
    })
  }

  function handleEvent(event: AgentStreamEvent): void {
    if (event.type === 'goal_updated') {
      syncGoalFromServer(event.sessionId, event.goal)
      if (pendingGoalStatusRef.current) {
        pendingGoalStatusRef.current = false
        onSystemNotice(formatGoalStatusMessage(event.goal))
      }
    }
    if (event.type === 'plan_updated') {
      // 仅处理当前可见会话的 plan 事件；其它会话的 plan 只入 store，不覆盖当前面板
      const isCurrent =
        event.sessionId === activeSessionId || event.sessionId === sessionIdRef.current
      syncPlanFromServer(event.sessionId, event.plan)
      if (!isCurrent) return
      if (event.plan && event.plan.status !== 'active') {
        clearPlanSendAck()
      }
      setActivePlan(event.plan)
      if (pendingPlanStatusRef.current) {
        pendingPlanStatusRef.current = false
        onSystemNotice(formatPlanStatusMessage(event.plan))
      } else if (event.plan && event.plan.status !== 'cleared') {
        // create / tool 更新：面板靠 state；slash 非 get 已有 notice
      }
    }
    if (event.type === 'memory_sync') {
      const isCurrent =
        event.sessionId === activeSessionId || event.sessionId === sessionIdRef.current
      syncPlanFromServer(event.sessionId, event.plan)
      if (!isCurrent) return
      setActivePlan(event.plan ?? null)
    }
    if (event.type === 'plugins_updated') {
      bumpPluginHub()
    }
    const ctx: ChatStreamCtx = {
      sessionIdRef,
      runStartedAt,
      llm,
      setActiveSessionId,
      bumpSessionList,
      setMessages,
      setSessionLoading,
      setCheckpoint,
      setRunStatus,
      setBusy,
      setActiveRequestId,
      setPendingHtl: useUiStore.getState().setGlobalHitl,
      clearPendingHitlForSession: useUiStore.getState().clearGlobalHitlForSession,
      clearPendingHitlByCallId: useUiStore.getState().clearGlobalHitlByCallId,
      applySessionMessages,
      prependSessionMessages,
      setHistoryMeta,
      onRemoteMeta: (id) => setBoundRemoteTargetId(id),
      hasLiveStreaming: (sid) => {
        const snap = peekSessionSnapshot(sid)
        // 仅 busy / 仍有绑定 request 的 streaming 视为真正在跑；裸 streaming 旗标不够权威
        if (snap?.busy) return true
        if (snap?.requestId && snap.messages.some((m) => m.streaming)) return true
        return (
          sessionIdRef.current === sid &&
          (busy || useChatMessages.getState().messages.some((m) => m.streaming))
        )
      },
      noteRunStarted: (requestId) => {
        const sid = pendingRunSessionRef.current ?? sessionIdRef.current
        pendingRunSessionRef.current = null
        if (sid && sid !== 'new') bindRequestToSession(requestId, sid)
      },
    }
    dispatchChatStreamEvent(event, ctx)
  }

  function onGoalControl(payload: {
    action: 'set' | 'pause' | 'resume' | 'clear' | 'get' | 'confirm'
    objective?: string
    message: string
  }): void {
    const sid = activeSessionId ?? sessionIdRef.current
    if (!wsRef.current || !sid || sid === 'new') {
      onSystemNotice('请先发送一条消息以创建会话，再使用 /goal')
      return
    }
    wsRef.current.send({
      type: 'goal_control',
      sessionId: sid,
      action: payload.action,
      objective: payload.objective,
    })
    if (payload.action === 'get') {
      pendingGoalStatusRef.current = true
    } else if (payload.action !== 'set') {
      onSystemNotice(payload.message)
    }
  }

  function onPlanControl(payload: {
    action: 'create' | 'pause' | 'resume' | 'done' | 'get' | 'clear' | 'update_todo' | 'delete_todo'
    objective?: string
    kindHint?: 'project' | 'feature' | 'problem'
    title?: string
    todoId?: string
    todoTitle?: string
    todoStatus?: import('@waw/shared-types').PlanTodoStatus
    message: string
  }): void {
    const sid = activeSessionId ?? sessionIdRef.current
    if (!wsRef.current || !sid || sid === 'new') {
      onSystemNotice('请先发送一条消息以创建会话，再使用 /plan')
      return
    }
    wsRef.current.send({
      type: 'plan_control',
      sessionId: sid,
      action: payload.action,
      objective: payload.objective,
      kind: payload.kindHint,
      title: payload.title,
      todoId: payload.todoId,
      todoTitle: payload.todoTitle,
      todoStatus: payload.todoStatus,
    })
    if (payload.action === 'get') {
      pendingPlanStatusRef.current = true
    } else {
      onSystemNotice(payload.message)
    }
  }

  function confirmPlanBeforeSend(): Promise<boolean> {
    if (!isPlanActiveForSendConfirm(activePlan)) {
      return Promise.resolve(true)
    }
    // 用户已确认过当前 active plan 的发送前确认（且当前项未变）→ 免弹
    if (activePlan && hasAcknowledgedPlanSendConfirm(activePlan)) {
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      planConfirmResolver.current = resolve
      setPlanConfirmOpen(true)
    })
  }

  function sendRun(payload: ChatSubmitPayload): void {
    if (!wsRef.current || busy) return
    const refs: AttachmentRef[] = pendingFiles.map((a) => ({
      id: a.id,
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
      url: a.url,
      thumbUrl: a.thumbUrl,
    }))
    const display =
      payload.displayText.trim() || refs.map((r) => r.filename).join(', ') || '(slash)'
    setMessages((prev) => [
      ...prev,
      {
        id: randomUUID(),
        role: 'user',
        text: display,
        requestId: null,
        streaming: false,
        attachments: refs,
      },
      {
        id: randomUUID(),
        role: 'assistant',
        text: '',
        requestId: null,
        streaming: true,
        blocks: createAssistantBlocks(),
      },
    ])
    setBusy(true)
    setCheckpoint(null)
    pendingRunSessionRef.current = sessionIdRef.current
    wsRef.current.send({
      type: 'run',
      agentId: selectedAgentId,
      input: payload.prompt,
      // 展开前的原话（`/init` 等）：服务端用它落 UI 消息，重连后不显示整页指令。
      displayText: payload.displayText.trim() || undefined,
      sessionId: sessionIdRef.current ?? 'new',
      attachmentIds: refs.map((r) => r.id),
      attachments: refs,
      modelId: llm.selectedModelId || undefined,
      reasoningEffort: llm.reasoningEffort,
      goalObjective: payload.goalObjective,
    })
    setPendingFiles([])
  }

  /** 运行中用户插队消息：写入服务端运行动作队列 */
  function sendQueue(payload: ChatSubmitPayload): void {
    if (!wsRef.current) return
    const sid = sessionIdRef.current ?? activeSessionId
    if (!sid || sid === 'new') {
      onSystemNotice?.('请先建立会话再发送')
      return
    }
    const refs: AttachmentRef[] = pendingFiles.map((a) => ({
      id: a.id,
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
      url: a.url,
      thumbUrl: a.thumbUrl,
    }))
    const display =
      payload.displayText.trim() || refs.map((r) => r.filename).join(', ') || '(排队消息)'
    setMessages((prev) => [
      ...prev,
      {
        id: randomUUID(),
        role: 'user',
        text: display,
        requestId: null,
        streaming: false,
        attachments: refs,
      },
      {
        id: randomUUID(),
        role: 'system',
        text: '（已加入运行队列，模型将按优先级一并处理）',
        requestId: null,
        streaming: false,
      },
    ])
    wsRef.current.send({
      type: 'queue',
      sessionId: sid,
      input: payload.prompt,
      attachments: refs,
    })
    setPendingFiles([])
  }

  function onSystemNotice(text: string): void {
    log.info('slash notice', { text: text.slice(0, 80) })
    setMessages((prev) => [
      ...prev,
      {
        id: randomUUID(),
        role: 'system',
        text,
        requestId: null,
        streaming: false,
      },
    ])
  }

  async function onPickFiles(files: FileList | File[]): Promise<void> {
    const list = [...files]
    let hadError = false
    for (const f of list) {
      try {
        const att = await uploadFile(f, setUploadProg)
        setPendingFiles((prev) => [...prev, att])
      } catch (err) {
        hadError = true
        log.error('upload failed', { err: err instanceof Error ? err.message : String(err) })
        // 出错时保留错误提示（勿用 setUploadProg(null) 覆盖清除）
        setUploadProg({
          attachmentId: '',
          filename: f.name,
          loaded: 0,
          total: f.size,
          phase: 'error',
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    // 仅全部成功才清除进度；有失败保留错误条便于用户看到
    if (!hadError) setUploadProg(null)
  }

  function interrupt(): void {
    const fromMsg = useChatMessages
      .getState()
      .messages.find((m) => m.streaming && m.requestId)?.requestId
    const rid = activeRequestIdRef.current ?? fromMsg
    const sid = sessionIdRef.current
    if (!rid && (!sid || sid === 'new')) return
    getAgentWs().send({
      type: 'interrupt',
      requestId: rid ?? '',
      sessionId: sid && sid !== 'new' ? sid : undefined,
    })
    if (!rid) return
    // 强制本地立即结束本轮：工具卡、思考计时都跟对话 streaming 走，不另开钟
    setMessages((prev) =>
      prev.map((m) => {
        if (!m.streaming) return m
        const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
        return { ...m, blocks, text: textFromBlocks(blocks), streaming: false }
      }),
    )
    setBusy(false)
    setActiveRequestId(null)
    setRunStatus((s) => (s ? { ...s, running: false } : s))
  }

  function regenerate(): void {
    const sid = sessionIdRef.current
    if (!wsRef.current || !sid || sid === 'new' || !canRegenerate) return
    setMessages((prev) => {
      let lastUser = -1
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i]?.role === 'user') {
          lastUser = i
          break
        }
      }
      if (lastUser < 0) return prev
      return [
        ...prev.slice(0, lastUser + 1),
        {
          id: randomUUID(),
          role: 'assistant',
          text: '',
          requestId: null,
          streaming: true,
          blocks: createAssistantBlocks(),
        },
      ]
    })
    setBusy(true)
    setCheckpoint(null)
    pendingRunSessionRef.current = sid
    wsRef.current.send({
      type: 'regenerate',
      sessionId: sid,
      agentId: selectedAgentId,
      modelId: llm.selectedModelId || undefined,
      reasoningEffort: llm.reasoningEffort,
    })
  }

  function resume(): void {
    if (!wsRef.current || !sessionIdRef.current || busy) {
      return
    }
    setBusy(true)
    setMessages((prev) => [
      ...prev,
      {
        id: randomUUID(),
        role: 'assistant',
        text: '',
        requestId: checkpoint?.requestId ?? null,
        streaming: true,
        blocks: createAssistantBlocks(),
      },
    ])
    wsRef.current.send({
      type: 'resume',
      sessionId: sessionIdRef.current,
      requestId: checkpoint?.requestId,
      modelId: llm.selectedModelId || undefined,
      reasoningEffort: llm.reasoningEffort,
    })
  }

  return {
    token,
    user,
    logout,
    refreshSession,
    selectedAgentId,
    setView,
    activeSessionId,
    sessionIdRef,
    llm,
    slashResources,
    sessionLoading,
    runStatus,
    setRunStatus,
    boundRemoteTargetId,
    setBoundRemoteTargetId,
    connected,
    connError,
    busy,
    activeRequestId,
    activePlan,
    planConfirmOpen,
    setPlanConfirmOpen,
    planConfirmResolver,
    checkpoint,
    pendingFiles,
    setPendingFiles,
    uploadProg,
    onWorkflowTerminal,
    loadOlderHistory,
    onGoalControl,
    onPlanControl,
    confirmPlanBeforeSend,
    sendRun,
    sendQueue,
    onSystemNotice,
    onPickFiles,
    interrupt,
    regenerate,
    resume,
    acknowledgePlanSendConfirm,
    clearPlanSendAck,
    canRegenerate,
  }
}
