import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'

// WebSocket 客户端：连 agent-service，握手带 token 鉴权，浏览器发控制消息、接收流式事件。
export interface WsHandlers {
  onEvent: (e: AgentStreamEvent) => void
  onOpen?: () => void
  onClose?: () => void
}

export class AgentWsClient {
  private ws: WebSocket | null = null

  constructor(
    private readonly baseUrl: string = import.meta.env.VITE_WS_URL ?? 'ws://127.0.0.1:3001/agent',
  ) {}

  connect(token: string, handlers: WsHandlers): void {
    const url = `${this.baseUrl}?token=${encodeURIComponent(token)}`
    this.ws = new WebSocket(url)
    this.ws.onopen = () => handlers.onOpen?.()
    this.ws.onclose = () => handlers.onClose?.()
    this.ws.onmessage = (ev) => {
      try {
        handlers.onEvent(JSON.parse((ev as MessageEvent).data) as AgentStreamEvent)
      } catch {
        // 忽略畸形消息
      }
    }
  }

  send(msg: AgentControlMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      // NestJS WsAdapter 按 {event, data} 信封路由 @SubscribeMessage('agent')，需包一层。
      this.ws.send(JSON.stringify({ event: 'agent', data: msg }))
    }
  }

  close(): void {
    this.ws?.close()
    this.ws = null
  }
}
