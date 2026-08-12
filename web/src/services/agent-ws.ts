// WebSocket 客户端：连 agent-service，握手带 token 鉴权，浏览器发控制消息、接收流式事件。
// Q72 实时通道可观测：连接生命周期与消息收发都落日志，带 requestId/sessionId。
import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'
import { createLogger, setLogContext } from '../shared/logger'

const log = createLogger('agent-ws')

// 由当前页面地址推导同源 WS URL：http→ws、https→wss，复用 host。
// dev 下 Vite 代理 /agent → ws://127.0.0.1:3001，避免直连后端在 IPv4/IPv6 解析歧义下失败。
function sameOriginWsUrl(path: string): string {
  const proto = globalThis.location?.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = globalThis.location?.host ?? '127.0.0.1:5173'
  return `${proto}//${host}${path}`
}

export interface WsHandlers {
  onEvent: (e: AgentStreamEvent) => void
  onOpen?: () => void
  onClose?: () => void
}

export class AgentWsClient {
  private ws: WebSocket | null = null

  // 默认走同源 /agent（dev 由 Vite 代理到 agent-service:3001，prod 由网关转发），
  // 避免硬编码 127.0.0.1:3001 在 localhost↔127.0.0.1 的 IPv4/IPv6 解析歧义下连不上（Q8）。
  constructor(
    private readonly baseUrl: string = import.meta.env.VITE_WS_URL ?? sameOriginWsUrl('/agent'),
  ) {}

  connect(token: string, handlers: WsHandlers): void {
    const url = `${this.baseUrl}?token=${encodeURIComponent(token)}`
    log.info('ws connect', { url })
    this.ws = new WebSocket(url)
    this.ws.onopen = () => {
      log.info('ws open')
      handlers.onOpen?.()
    }
    this.ws.onclose = (ev) => {
      const e = ev as CloseEvent | undefined
      log.warn('ws close', { code: e?.code, reason: e?.reason })
      handlers.onClose?.()
    }
    this.ws.onerror = () => {
      // onclose 会随后触发，这里只记错误信号；不重复 onClose 语义
      log.error('ws error')
    }
    this.ws.onmessage = (ev) => {
      try {
        const event = JSON.parse((ev as MessageEvent).data) as AgentStreamEvent
        // 服务端 session 事件下发 requestId/sessionId，注入日志上下文，后续 token/done 都自带
        if (event.type === 'tool_call' && event.tool === 'session') {
          const args = event.args as { sessionId?: string; requestId?: string }
          if (args.sessionId) setLogContext({ sessionId: args.sessionId })
          if (event.requestId) setLogContext({ requestId: event.requestId })
        }
        log.debug('← event', {
          type: event.type,
          requestId: 'requestId' in event ? event.requestId : undefined,
        })
        handlers.onEvent(event)
      } catch {
        log.warn('← malformed message, ignored')
      }
    }
  }

  send(msg: AgentControlMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      // NestJS WsAdapter 按 {event, data} 信封路由 @SubscribeMessage('agent')，需包一层。
      const envelope = { event: 'agent', data: msg }
      log.debug('→ send', {
        msgType: msg.type,
        requestId: (msg as { requestId?: string }).requestId,
      })
      this.ws.send(JSON.stringify(envelope))
    } else {
      log.warn('send dropped: ws not open', { msgType: msg.type, readyState: this.ws?.readyState })
    }
  }

  close(): void {
    log.info('ws close() called')
    this.ws?.close()
    this.ws = null
  }
}
