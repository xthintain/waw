// 聊天页：连接 agent-service WS，发送消息 → 流式渲染 agent 输出，可中断。
// 关键：requestId 由服务端在 session tool_call 事件中下发，前端需先绑定再追加 token。
import { useEffect, useRef, useState } from 'react'
import type { AgentStreamEvent } from '@waw/shared-types'
import { AgentWsClient } from '../services/agent-ws'
import { useAuthStore } from '../stores/auth.store'
import { createLogger } from '../shared/logger'

const log = createLogger('ChatPage')

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  requestId: string | null // null = 等待服务端在 session 事件中下发 requestId
  streaming: boolean
}

export function ChatPage() {
  const token = useAuthStore((s) => s.token)
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [connected, setConnected] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const wsRef = useRef<AgentWsClient | null>(null)
  const sessionIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!token) {
      return
    }
    log.info('mount, connecting ws', { hasToken: true, sessionId: sessionIdRef.current })
    // active 标志：StrictMode dev 下 effect 会 mount→cleanup→remount，
    // 旧连接的 onclose 是异步事件，可能在新连接 onopen 之后才触发，
    // 若不隔离会把 connected 永久按成 false（页面卡在"连接中…"）。
    let active = true
    const ws = new AgentWsClient()
    wsRef.current = ws
    ws.connect(token, {
      onOpen: () => {
        if (active) setConnected(true)
      },
      onClose: () => {
        if (active) setConnected(false)
      },
      onEvent: (event) => {
        if (active) handleEvent(event)
      },
    })
    return () => {
      log.info('unmount, closing ws')
      active = false
      ws.close()
    }
    // handleEvent 是闭包，effect 只在 token 变化时重跑；deps 只列 token 是有意为之
  }, [token])

  function handleEvent(event: AgentStreamEvent): void {
    if (event.type === 'tool_call' && event.tool === 'session') {
      // 服务端下发会话绑定：把"待绑定"的 assistant 消息关联到真实 requestId
      const args = event.args as { sessionId?: string }
      if (args.sessionId) {
        sessionIdRef.current = args.sessionId
      }
      log.info('session bound', { requestId: event.requestId, sessionId: args.sessionId })
      setMessages((prev) =>
        prev.map((m) =>
          m.requestId === null && m.streaming ? { ...m, requestId: event.requestId } : m,
        ),
      )
      setActiveRequestId(event.requestId)
      return
    }
    if (event.type === 'token') {
      setMessages((prev) =>
        prev.map((m) =>
          m.requestId === event.requestId ? { ...m, text: m.text + event.text } : m,
        ),
      )
      return
    }
    if (event.type === 'done' || event.type === 'error') {
      log.info('run finished', { type: event.type, requestId: event.requestId })
      if (event.type === 'error') {
        setMessages((prev) =>
          prev.map((m) =>
            m.requestId === event.requestId
              ? { ...m, text: m.text + `\n[错误] ${event.message}`, streaming: false }
              : m,
          ),
        )
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.requestId === event.requestId ? { ...m, streaming: false } : m)),
        )
      }
      setBusy(false)
      setActiveRequestId(null)
    }
  }

  function send(): void {
    const text = input.trim()
    if (!text || !wsRef.current || busy) {
      return
    }
    log.info('send', { len: text.length, sessionId: sessionIdRef.current ?? 'new' })
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: 'user', text, requestId: null, streaming: false },
      { id: crypto.randomUUID(), role: 'assistant', text: '', requestId: null, streaming: true },
    ])
    setBusy(true)
    wsRef.current.send({
      type: 'run',
      agentId: 'default',
      input: text,
      sessionId: sessionIdRef.current ?? 'new',
    })
    setInput('')
  }

  function interrupt(): void {
    if (activeRequestId && wsRef.current) {
      wsRef.current.send({ type: 'interrupt', requestId: activeRequestId })
    }
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b px-4 py-2">
        <h2 className="text-lg font-semibold">聊天</h2>
        <div className="flex items-center gap-3 text-sm text-gray-500">
          <span className={connected ? 'text-green-600' : 'text-gray-400'}>
            {connected ? '已连接' : '连接中…'}
          </span>
          <span>{user?.email}</span>
          <button onClick={logout} className="underline">
            登出
          </button>
        </div>
      </header>

      <div className="flex-1 space-y-3 overflow-auto p-4">
        {messages.length === 0 && (
          <p className="text-gray-400">
            发送一条消息开始与 agent 对话（无 LLM_API_KEY 时使用 stub 回复）。
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={m.role === 'user' ? 'text-right' : ''}>
            <span
              className={
                m.role === 'user'
                  ? 'inline-block rounded bg-gray-900 px-3 py-1 text-white'
                  : 'inline-block rounded bg-gray-100 px-3 py-1'
              }
            >
              {m.text}
              {m.streaming ? <span className="animate-pulse">▋</span> : null}
            </span>
          </div>
        ))}
      </div>

      <div className="flex gap-2 border-t p-3">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          placeholder="输入消息，回车发送"
          className="flex-1 rounded border px-3 py-2"
          disabled={busy}
        />
        {busy ? (
          <button
            onClick={interrupt}
            disabled={activeRequestId === null}
            className="rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50"
          >
            {activeRequestId ? '中断' : '处理中…'}
          </button>
        ) : (
          <button
            onClick={send}
            disabled={!connected}
            className="rounded bg-gray-900 px-4 py-2 text-white disabled:opacity-50"
          >
            发送
          </button>
        )}
      </div>
    </div>
  )
}
