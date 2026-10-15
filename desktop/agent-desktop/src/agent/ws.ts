import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'

function sameOriginWsUrl(path: string): string {
  const proto = globalThis.location?.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = globalThis.location?.host ?? '127.0.0.1:5190'
  return `${proto}//${host}${path}`
}

export type WsHandlers = {
  onEvent: (e: AgentStreamEvent) => void
  onOpen?: () => void
  onClose?: () => void
}

type Listener = WsHandlers

export class AgentWsClient {
  private ws: WebSocket | null = null
  private listeners = new Set<Listener>()
  private connected = false

  constructor(
    private readonly baseUrl: string = (import.meta.env.VITE_WS_URL as string | undefined) ??
      sameOriginWsUrl('/agent'),
  ) {}

  static _singleton: AgentWsClient | null = null

  get isConnected(): boolean {
    return this.connected
  }

  subscribe(h: WsHandlers): () => void {
    const listener: Listener = h
    this.listeners.add(listener)
    if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      queueMicrotask(() => {
        if (this.listeners.has(listener)) listener.onOpen?.()
      })
    }
    return () => {
      this.listeners.delete(listener)
    }
  }

  connect(token: string, bootstrap = false): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      if (bootstrap) {
        for (const l of this.listeners) l.onOpen?.()
      }
      return
    }
    const url = `${this.baseUrl}?token=${encodeURIComponent(token)}`
    this.ws = new WebSocket(url)
    this.ws.onopen = () => {
      this.connected = true
      for (const l of this.listeners) l.onOpen?.()
    }
    this.ws.onclose = () => {
      this.connected = false
      for (const l of this.listeners) l.onClose?.()
    }
    this.ws.onerror = () => {
      /* onclose follows */
    }
    this.ws.onmessage = (ev) => {
      try {
        const event = JSON.parse((ev as MessageEvent).data) as AgentStreamEvent
        for (const l of this.listeners) l.onEvent(event)
      } catch {
        /* ignore */
      }
    }
  }

  send(msg: AgentControlMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ event: 'agent', data: msg }))
    }
  }

  disconnect(): void {
    this.ws?.close()
    this.ws = null
    this.connected = false
  }
}

export function getAgentWs(): AgentWsClient {
  if (!AgentWsClient._singleton) AgentWsClient._singleton = new AgentWsClient()
  return AgentWsClient._singleton
}
