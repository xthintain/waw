// AgentWsClient 单元测试：用 fake WebSocket 验证 URL 拼接、事件解析、发送门控、订阅/关闭。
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

  it('connect 拼接 token 到 URL 并触发订阅者的 onOpen', () => {
    const client = new AgentWsClient('ws://x/agent')
    const opened = vi.fn()
    client.subscribe({ onEvent: vi.fn(), onOpen: opened })
    client.connect('abc.def')
    const ws = FakeWebSocket.last!
    expect(ws.url).toBe('ws://x/agent?token=abc.def')
    ws.readyState = 1
    ws.onopen!()
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('onmessage 解析 JSON 后交给所有订阅者 onEvent', () => {
    const client = new AgentWsClient()
    const onEventA = vi.fn()
    const onEventB = vi.fn()
    client.subscribe({ onEvent: onEventA })
    client.subscribe({ onEvent: onEventB })
    client.connect('t')
    FakeWebSocket.last!.onmessage!({
      data: JSON.stringify({ type: 'token', text: 'hi', requestId: 'r1' }),
    })
    expect(onEventA).toHaveBeenCalledWith({ type: 'token', text: 'hi', requestId: 'r1' })
    expect(onEventB).toHaveBeenCalledWith({ type: 'token', text: 'hi', requestId: 'r1' })
  })

  it('onmessage 忽略畸形消息', () => {
    const client = new AgentWsClient()
    const onEvent = vi.fn()
    client.subscribe({ onEvent })
    client.connect('t')
    FakeWebSocket.last!.onmessage!({ data: 'not-json' })
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('send 仅在 OPEN 时发送并序列化为 JSON', () => {
    const client = new AgentWsClient()
    client.subscribe({ onEvent: vi.fn() })
    client.connect('t')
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

  it('close 关闭底层 ws 并通知订阅者 onClose', () => {
    const closed = vi.fn()
    const client = new AgentWsClient()
    client.subscribe({ onEvent: vi.fn(), onClose: closed })
    client.connect('t')
    client.close()
    expect(FakeWebSocket.last!.closed).toBe(true)
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('unsubscribe 后不再收到事件', () => {
    const client = new AgentWsClient()
    const onEvent = vi.fn()
    const unsub = client.subscribe({ onEvent })
    client.connect('t')
    unsub()
    FakeWebSocket.last!.onmessage!({ data: JSON.stringify({ type: 'done', requestId: 'r1' }) })
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('已连接时再次 connect 复用不断开，不重复建连', () => {
    const client = new AgentWsClient()
    client.subscribe({ onEvent: vi.fn() })
    client.connect('t')
    const first = FakeWebSocket.last!
    first.readyState = 1
    client.connect('t2') // 已 OPEN → 复用，不重建
    expect(FakeWebSocket.last).toBe(first)
    expect(first.closed).toBe(false)
  })
})
