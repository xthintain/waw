// ChatPage 测试：用 mock AgentWsClient 验证连接鉴权、run 发送、requestId 绑定、流式渲染、中断。
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// vi.hoisted 让 mock 工厂可引用同一个 MockWs 实例池（mock 工厂在文件顶部提升执行）。
const { MockWs } = vi.hoisted(() => {
  class MockWs {
    static instances: MockWs[] = []
    static last(): MockWs {
      return MockWs.instances[MockWs.instances.length - 1]!
    }
    handlers: { onEvent: (e: unknown) => void; onOpen?: () => void; onClose?: () => void } | null =
      null
    token = ''
    sent: unknown[] = []
    constructor() {
      MockWs.instances.push(this)
    }
    connect(token: string, handlers: MockWs['handlers']): void {
      this.token = token
      this.handlers = handlers
      handlers?.onOpen?.()
    }
    send(msg: unknown): void {
      this.sent.push(msg)
    }
    close(): void {}
    emit(event: unknown): void {
      this.handlers?.onEvent(event)
    }
  }
  return { MockWs }
})

vi.mock('../src/services/agent-ws', () => ({ AgentWsClient: MockWs }))

describe('ChatPage', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(
      'waw.auth',
      JSON.stringify({ token: 'T', refreshToken: 'R', user: { userId: 'u', email: 'user@x.com' } }),
    )
    MockWs.instances = []
    vi.resetModules()
  })

  it('挂载后连接 WS 并携带 token，显示已连接与用户邮箱', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    expect(MockWs.last().token).toBe('T')
    expect(screen.getByText('user@x.com')).toBeTruthy()
  })

  it('发送 run → 绑定 requestId → 流式 token 累积渲染 → done 收尾', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    const input = screen.getByPlaceholderText('输入消息，回车发送') as HTMLInputElement
    fireEvent.change(input, { target: { value: '你好' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))

    // 发出 run 控制消息
    await waitFor(() => expect(MockWs.last().sent).toHaveLength(1))
    expect(MockWs.last().sent[0]).toMatchObject({ type: 'run', input: '你好' })

    // 服务端下发会话绑定（真实 requestId）
    MockWs.last().emit({
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: 's1', requestId: 'r1' },
      callId: 'session',
      requestId: 'r1',
    })
    // 流式 token
    MockWs.last().emit({ type: 'token', text: 'Hello', requestId: 'r1' })
    MockWs.last().emit({ type: 'token', text: ' world', requestId: 'r1' })
    await waitFor(() => expect(screen.getByText('Hello world')).toBeTruthy())

    // done 收尾：回到发送按钮
    MockWs.last().emit({ type: 'done', requestId: 'r1' })
    await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy())
  })

  it('激活态下中断按钮发送 interrupt', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('输入消息，回车发送'), { target: { value: 'hi' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(MockWs.last().sent).toHaveLength(1))

    MockWs.last().emit({
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: 's1', requestId: 'r1' },
      callId: 'session',
      requestId: 'r1',
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '中断' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '中断' }))

    await waitFor(() => expect(MockWs.last().sent).toHaveLength(2))
    expect(MockWs.last().sent[1]).toEqual({ type: 'interrupt', requestId: 'r1' })
  })
})
