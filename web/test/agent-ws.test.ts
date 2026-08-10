// AgentWsClient 单元测试：用 fake WebSocket 验证 URL 拼接、事件解析、发送门控、关闭。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentWsClient } from '../src/services/agent-ws'

// 轻量 fake：捕获 url/handlers，暴露 readyState 与事件触发，记录 send。
class FakeWebSocket {
  static OPEN = 1
  static last: FakeWebSocket | null = null
  url: string
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  readyState = 0
  sent: string[] = []
  closed = false

  constructor(url: string) {
    this.url = url
    FakeWebSocket.last = this
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.closed = true
    this.readyState = 3
    this.onclose?.()
  }
}

describe('AgentWsClient', () => {
  const original = globalThis.WebSocket

  beforeEach(() => {
    FakeWebSocket.last = null
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  })
  afterEach(() => {
    globalThis.WebSocket = original
  })

  it('connect 拼接 token 到 URL 并触发 onOpen', () => {
    const client = new AgentWsClient('ws://x/agent')
    const opened = vi.fn()
    client.connect('abc.def', { onEvent: vi.fn(), onOpen: opened })
    const ws = FakeWebSocket.last!
    expect(ws.url).toBe('ws://x/agent?token=abc.def')
    ws.readyState = 1
    ws.onopen!()
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('onmessage 解析 JSON 后交给 onEvent', () => {
    const client = new AgentWsClient()
    const onEvent = vi.fn()
    client.connect('t', { onEvent })
    const ws = FakeWebSocket.last!
    ws.onmessage!({ data: JSON.stringify({ type: 'token', text: 'hi', requestId: 'r1' }) })
    expect(onEvent).toHaveBeenCalledWith({ type: 'token', text: 'hi', requestId: 'r1' })
  })

  it('onmessage 忽略畸形消息', () => {
    const client = new AgentWsClient()
    const onEvent = vi.fn()
    client.connect('t', { onEvent })
    FakeWebSocket.last!.onmessage!({ data: 'not-json' })
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('send 仅在 OPEN 时发送并序列化为 JSON', () => {
    const client = new AgentWsClient()
    client.connect('t', { onEvent: vi.fn() })
    const ws = FakeWebSocket.last!
    // readyState=0（CONNECTING）→ 不发送
    client.send({ type: 'interrupt', requestId: 'r' })
    expect(ws.sent).toHaveLength(0)
    ws.readyState = 1
    client.send({ type: 'interrupt', requestId: 'r' })
    expect(ws.sent).toHaveLength(1)
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      event: 'agent',
      data: { type: 'interrupt', requestId: 'r' },
    })
  })

  it('close 关闭底层 ws 并触发 onClose', () => {
    const closed = vi.fn()
    const client = new AgentWsClient()
    client.connect('t', { onEvent: vi.fn(), onClose: closed })
    client.close()
    expect(FakeWebSocket.last!.closed).toBe(true)
    expect(closed).toHaveBeenCalledTimes(1)
  })
})
