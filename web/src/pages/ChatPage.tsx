// ChatPage：sessionId 与 ui.store activeSessionId 对齐
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  AgentStreamEvent,
  Attachment,
  AttachmentRef,
  CheckpointSummary,
  PendingHitl,
  SessionMessage,
  WorkflowRunSummary,
} from '@waw/shared-types'
import { AssistantMessageBody } from '../components/chat/AssistantMessageBody'
import { ChatModelControls, useChatLlmControls } from '../components/chat/ChatModelControls'
import { ChatInput, type ChatSubmitPayload } from '../components/chat/ChatInput'
import { ChatStatusBar, type ChatRunStatus } from '../components/chat/ChatStatusBar'
import { ShellApprovalModal } from '../components/chat/ShellApprovalModal'
import { WorkflowRunRail } from '../components/chat/workflow-run-rail'
import { pluginHubApi } from '../services/api'
import { AgentWsClient } from '../services/agent-ws'
import { createAssistantBlocks, ensureBlocks } from '../lib/assistant-blocks'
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
import { useStickToBottom } from '../lib/use-stick-to-bottom'
import { readPersistedSessionId, useUiStore } from '../stores/ui.store'

const log = createLogger('ChatPage')

type ChatMessage = ChatUiMessage

export function ChatPage() {
  const token = useAuthStore((s) => s.token)
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const ensureFreshAccessToken = useAuthStore((s) => s.ensureFreshAccessToken)
  const refreshSession = useAuthStore((s) => s.refreshSession)
  const selectedAgentId = useUiStore((s) => s.selectedAgentId)
  const sessionSwitchNonce = useUiStore((s) => s.sessionSwitchNonce)
  const setActiveSessionId = useUiStore((s) => s.setActiveSessionId)
  const bumpSessionList = useUiStore((s) => s.bumpSessionList)
  const setView = useUiStore((s) => s.setView)
  const activeSessionId = useUiStore((s) => s.activeSessionId)

  const sessionIdRef = useRef<string | null>(readPersistedSessionId())
  const llm = useChatLlmControls(activeSessionId ?? sessionIdRef.current)
  const goalContinueRef = useRef(false)
  const goalContinueCountRef = useRef(0)
  const [slashResources, setSlashResources] = useState<
    import('../lib/slash/types').SlashResourceItem[]
  >([])

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sessionLoading, setSessionLoading] = useState(() => {
    const id = readPersistedSessionId()
    return Boolean(id && id !== 'new')
  })
  const [runStatus, setRunStatus] = useState<ChatRunStatus | null>(null)
  const [connected, setConnected] = useState(false)
  const [connError, setConnError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const [pendingHtl, setPendingHtl] = useState<PendingHitl | null>(null)
  const [htlInput, setHtlInput] = useState('')
  const [checkpoint, setCheckpoint] = useState<CheckpointSummary | null>(null)
  const [pendingFiles, setPendingFiles] = useState<Attachment[]>([])
  const [uploadProg, setUploadProg] = useState<UploadProgress | null>(null)
  const wsRef = useRef<AgentWsClient | null>(null)
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const connectGen = useRef(0)
  const runStartedAt = useRef<number | null>(null)
  const lastMessageFingerprint = messages
    .map((m) => {
      const blockSig = (m.blocks ?? [])
        .map((b) => {
          if (b.kind === 'text') return `t${b.text.length}`
          if (b.kind === 'thinking') return `k${b.status[0]}${b.text.length}`
          if (b.kind === 'workflow_result') return `w${b.runId}:${b.status}`
          if (b.kind === 'tool') return `o${b.run.callId}:${b.run.status[0]}${b.run.result ? 1 : 0}`
          return 'x'
        })
        .join(',')
      return `${m.id}:${m.streaming ? 1 : 0}:${m.text.length}:${blockSig}`
    })
    .join('|')
  const { listRef, onScroll, stickToBottom } = useStickToBottom([
    lastMessageFingerprint,
    busy,
    sessionLoading,
    pendingHtl?.callId ?? null,
    checkpoint?.requestId ?? null,
  ])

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
      if (runStartedAt.current) {
        setRunStatus((s) => (s ? { ...s, elapsedMs: Date.now() - runStartedAt.current! } : s))
      }
    }, 200)
    return () => window.clearInterval(id)
  }, [runStatus?.running])

  useEffect(() => {
    void pluginHubApi
      .list()
      .then((list) => {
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
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!token) {
      return
    }
    let active = true
    const gen = ++connectGen.current

    async function connectWs(): Promise<void> {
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
      log.info('mount, connecting ws', { hasToken: true, sessionId: sessionIdRef.current })
      wsRef.current?.close()
      const ws = new AgentWsClient()
      wsRef.current = ws
      ws.connect(access, {
        onOpen: () => {
          if (!active || gen !== connectGen.current) return
          setConnected(true)
          setConnError(null)
          if (sessionIdRef.current && sessionIdRef.current !== 'new') {
            ws.send({ type: 'sync', sessionId: sessionIdRef.current })
          }
        },
        onClose: () => {
          if (!active || gen !== connectGen.current) return
          setConnected(false)
          // 断线后尝试 refresh 再连（覆盖 access 过期被拒）
          if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
          reconnectTimer.current = setTimeout(() => {
            void (async () => {
              if (!active || gen !== connectGen.current) return
              try {
                await refreshSession()
                await connectWs()
              } catch {
                setConnError('连接失败（鉴权失效），请重新登录')
              }
            })()
          }, 800)
        },
        onEvent: (event) => {
          if (active) handleEvent(event)
        },
      })
    }

    void connectWs()
    return () => {
      active = false
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [token, ensureFreshAccessToken, refreshSession])

  // 侧栏切换会话：在绘制前清空，避免先闪一帧旧会话内容
  useLayoutEffect(() => {
    if (sessionSwitchNonce === 0) return
    const id = readPersistedSessionId()
    sessionIdRef.current = id
    setMessages([])
    setCheckpoint(null)
    setBusy(false)
    setActiveRequestId(null)
    setPendingHtl(null)
    setRunStatus(null)
    // 有目标会话时进入加载态，避免空对话提示闪一下
    setSessionLoading(Boolean(id && id !== 'new'))
  }, [sessionSwitchNonce])

  // 切换后（或断线重连后）向当前会话发 sync；不断言清空，避免重连时闪空
  useEffect(() => {
    if (sessionSwitchNonce === 0) return
    const id = sessionIdRef.current
    if (id && id !== 'new' && wsRef.current && connected) {
      wsRef.current.send({ type: 'sync', sessionId: id })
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
    setMessages(messagesFromSession(list))
  }

  function handleEvent(event: AgentStreamEvent): void {
    const ctx: ChatStreamCtx = {
      sessionIdRef,
      runStartedAt,
      goalContinueRef,
      goalContinueCountRef,
      llm,
      setActiveSessionId,
      bumpSessionList,
      setMessages,
      setSessionLoading,
      setCheckpoint,
      setRunStatus,
      setBusy,
      setActiveRequestId,
      setPendingHtl,
      sendRun,
      applySessionMessages,
    }
    dispatchChatStreamEvent(event, ctx)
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
    stickToBottom()
    setMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        role: 'user',
        text: display,
        requestId: null,
        streaming: false,
        attachments: refs,
      },
      {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: '',
        requestId: null,
        streaming: true,
        blocks: createAssistantBlocks(),
      },
    ])
    setBusy(true)
    setCheckpoint(null)
    if (payload.slashMeta?.command === 'goal' && !payload.slashMeta?.autoContinue) {
      goalContinueCountRef.current = 0
    }
    wsRef.current.send({
      type: 'run',
      agentId: selectedAgentId,
      input: payload.prompt,
      sessionId: sessionIdRef.current ?? 'new',
      attachmentIds: refs.map((r) => r.id),
      attachments: refs,
      modelId: llm.selectedModelId || undefined,
      reasoningEffort: llm.reasoningEffort,
    })
    setPendingFiles([])
  }

  function onSystemNotice(text: string): void {
    log.info('slash notice', { text: text.slice(0, 80) })
    setMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        role: 'system',
        text,
        requestId: null,
        streaming: false,
      },
    ])
  }

  async function onPickFiles(files: FileList | File[]): Promise<void> {
    const list = [...files]
    for (const f of list) {
      try {
        const att = await uploadFile(f, setUploadProg)
        setPendingFiles((prev) => [...prev, att])
      } catch (err) {
        log.error('upload failed', { err: err instanceof Error ? err.message : String(err) })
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
    setUploadProg(null)
  }

  function interrupt(): void {
    if (activeRequestId && wsRef.current) {
      wsRef.current.send({ type: 'interrupt', requestId: activeRequestId })
    }
  }

  function resume(): void {
    if (!wsRef.current || !sessionIdRef.current || busy) {
      return
    }
    stickToBottom()
    setBusy(true)
    setMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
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
    })
  }

  function respondHtl(responseOverride?: string): void {
    if (!pendingHtl || !wsRef.current) {
      return
    }
    const response = (responseOverride ?? htlInput).trim()
    if (!response) {
      return
    }
    wsRef.current.send({ type: 'hitl_response', callId: pendingHtl.callId, response })
    setPendingHtl(null)
    setHtlInput('')
  }

  const isShellApproval = pendingHtl?.kind === 'shell_approval'

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        if (e.dataTransfer.files?.length) {
          void onPickFiles(e.dataTransfer.files)
        }
      }}
    >
      <header className="flex items-center justify-between border-b px-4 py-2">
        <h2 className="text-lg font-semibold">
          聊天 <span className="text-sm font-normal text-gray-400">· {selectedAgentId}</span>
        </h2>
        <div className="flex items-center gap-3 text-sm text-gray-500">
          <span className={connected ? 'text-green-600' : 'text-gray-400'}>
            {connected ? '已连接' : connError ? connError : '连接中…'}
          </span>
          <span>{user?.email}</span>
          {!connected && connError ? (
            <button
              type="button"
              className="underline"
              onClick={() => {
                void (async () => {
                  try {
                    await refreshSession()
                  } catch {
                    logout()
                  }
                })()
              }}
            >
              重试
            </button>
          ) : null}
          <button onClick={logout} className="underline">
            登出
          </button>
        </div>
      </header>

      <ChatModelControls
        loading={llm.loading}
        loadError={llm.loadError}
        options={llm.options}
        selected={llm.selected}
        selectedModelId={llm.selectedModelId}
        reasoningEffort={llm.reasoningEffort}
        reasoningOptions={llm.reasoningOptions}
        onModelChange={(id) => void llm.selectModel(id)}
        onReasoningChange={llm.selectReasoning}
        onRetry={() => void llm.reload()}
        disabled={busy}
      />

      <ChatStatusBar status={runStatus} />

      <div ref={listRef} onScroll={onScroll} className="flex-1 space-y-3 overflow-auto p-4">
        {!sessionLoading && messages.length === 0 && (
          <p className="text-[var(--color-ink-muted)]">
            支持 Markdown 回复；可拖拽/粘贴上传图片与文件（≤50MB，大文件自动分块）。
          </p>
        )}
        {messages.map((m) => {
          const onlyWorkflowResult =
            m.role === 'assistant' &&
            m.blocks?.length === 1 &&
            m.blocks[0]?.kind === 'workflow_result'
          const hasToolBlock =
            m.role === 'assistant' && (m.blocks?.some((b) => b.kind === 'tool') ?? false)
          return (
            <div
              key={m.id}
              className={
                m.role === 'user' ? 'text-right' : m.role === 'system' ? 'text-center' : ''
              }
            >
              <div
                className={
                  onlyWorkflowResult
                    ? 'block max-w-full'
                    : m.role === 'user'
                      ? 'chat-bubble-user'
                      : m.role === 'system'
                        ? 'chat-bubble-system'
                        : hasToolBlock
                          ? 'chat-bubble-assistant chat-bubble-assistant--tools'
                          : 'chat-bubble-assistant'
                }
              >
                {m.attachments && m.attachments.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-2">
                    {m.attachments.map((a) => (
                      <AttachmentChip key={a.id} a={a} dark={m.role === 'user'} />
                    ))}
                  </div>
                )}
                {m.role === 'assistant' ? (
                  <AssistantMessageBody
                    blocks={ensureBlocks(m.blocks, m.text)}
                    streaming={m.streaming}
                  />
                ) : (
                  <span className="whitespace-pre-wrap text-sm">{m.text}</span>
                )}
              </div>
            </div>
          )
        })}
        <div aria-hidden className="h-px w-full shrink-0" />
      </div>

      {checkpoint && !busy && (
        <div className="flex items-center justify-between border-t bg-orange-50 px-3 py-2 text-sm">
          <span className="text-orange-900">存在断点（{checkpoint.status}），可续联</span>
          <button onClick={resume} className="rounded bg-orange-700 px-3 py-1 text-white">
            继续
          </button>
        </div>
      )}

      {pendingHtl && isShellApproval ? (
        <ShellApprovalModal pending={pendingHtl} onRespond={(r) => respondHtl(r)} />
      ) : null}

      {pendingHtl && !isShellApproval ? (
        <div className="border-t bg-amber-50 p-3">
          <div className="text-sm text-amber-900">需要确认：{pendingHtl.prompt}</div>
          <div className="mt-2 flex gap-2">
            <input
              value={htlInput}
              onChange={(e) => setHtlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  respondHtl()
                }
              }}
              placeholder="输入回复，回车发送"
              className="ui-field flex-1"
            />
            <button
              onClick={() => respondHtl()}
              className="rounded bg-amber-600 px-4 py-2 text-white"
            >
              回复
            </button>
          </div>
        </div>
      ) : null}

      {(pendingFiles.length > 0 || uploadProg) && (
        <div className="border-t bg-gray-50 px-3 py-2 text-sm">
          {uploadProg && (
            <div className="mb-1 text-gray-600">
              上传 {uploadProg.filename} · {uploadProg.phase}
              {uploadProg.total
                ? ` ${Math.min(100, Math.round((uploadProg.loaded / uploadProg.total) * 100))}%`
                : ''}
              {uploadProg.error ? ` · ${uploadProg.error}` : ''}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {pendingFiles.map((a) => (
              <span key={a.id} className="ui-btn-ghost inline-flex items-center gap-1">
                <AttachmentChip a={a} />
                <button
                  className="text-gray-400 hover:text-red-600"
                  onClick={() => setPendingFiles((p) => p.filter((x) => x.id !== a.id))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <WorkflowRunRail
        sessionId={activeSessionId ?? sessionIdRef.current}
        onRunTerminal={onWorkflowTerminal}
      />

      <ChatInput
        busy={busy}
        connected={connected}
        pendingFiles={pendingFiles}
        uploadProg={uploadProg}
        onPickFiles={onPickFiles}
        onSubmit={sendRun}
        onInterrupt={interrupt}
        activeRequestId={activeRequestId}
        resources={slashResources}
        sessionId={activeSessionId ?? sessionIdRef.current}
        onSlashPanel={(panel, tab) => {
          if (panel === 'plugins') {
            const filter = tab === 'skill' || tab === 'mcp' || tab === 'plugin' ? tab : 'all'
            useUiStore.getState().setPluginHubFilter(filter)
            setView('plugins')
          } else {
            setView('workflows')
          }
        }}
        onSystemNotice={onSystemNotice}
      />
    </div>
  )
}

function AttachmentChip({ a, dark }: { a: AttachmentRef; dark?: boolean }) {
  const isImg = a.contentType.startsWith('image/')
  return (
    <a
      href={a.url}
      target="_blank"
      rel="noreferrer"
      className={
        dark
          ? 'chat-attach-chip chat-attach-chip--on-user'
          : 'chat-attach-chip chat-attach-chip--on-assistant'
      }
    >
      {isImg && a.thumbUrl ? (
        <img src={a.thumbUrl} alt={a.filename} className="h-8 w-8 rounded object-cover" />
      ) : (
        <span>📄</span>
      )}
      <span className="max-w-[120px] truncate">{a.filename}</span>
    </a>
  )
}
