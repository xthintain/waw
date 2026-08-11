import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'

// WebSocket 客户端：连 agent-service，握手带 token 鉴权，浏览器发控制消息、接收流式事件。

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
