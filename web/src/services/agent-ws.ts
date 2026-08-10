import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'

// WebSocket 客户端：连 agent-service，浏览器发控制消息、接收流式事件
export class AgentWsClient {
  private ws: WebSocket | null = null

  constructor(
    private readonly url: string = import.meta.env.VITE_WS_URL ?? 'ws://localhost:3001/agent',
  ) {}

  connect(onEvent: (e: AgentStreamEvent) => void): void {
    this.ws = new WebSocket(this.url)
    this.ws.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data) as AgentStreamEvent)
      } catch {
        // 忽略畸形消息
      }
    }
  }

  send(msg: AgentControlMessage): void {
    this.ws?.send(JSON.stringify(msg))
  }

  close(): void {
    this.ws?.close()
    this.ws = null
  }
}
