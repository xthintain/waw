// ChatPage 测试：用 mock AgentWsClient 验证连接鉴权、run 发送、requestId 绑定、流式渲染、中断。
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// vi.hoisted 让 mock 工厂可引用同一个 MockWs 实例池（mock 工厂在文件顶部提升执行）。
const { MockWs, mockGetAgentWs } = vi.hoisted(() => {
  class MockWs {
    static instance: MockWs | null = null
    static last(): MockWs {
      if (!MockWs.instance) MockWs.instance = new MockWs()
      return MockWs.instance
    }
    handlers: Set<{
      onEvent: (e: unknown) => void
      onOpen?: () => void
      onClose?: () => void
    }> = new Set()
    token = ''
    sent: unknown[] = []
    connect(token: string): void {
      this.token = token
      this.emitOpen()
    }
    emitOpen(): void {
      for (const h of this.handlers) h.onOpen?.()
    }
    subscribe(handlers: {
      onEvent: (e: unknown) => void
      onOpen?: () => void
      onClose?: () => void
    }): () => void {
      const wrapper = { ...handlers }
      this.handlers.add(wrapper)
      return () => {
        this.handlers.delete(wrapper)
      }
    }
    send(msg: unknown): void {
      this.sent.push(msg)
    }
    close(): void {}
    emit(event: unknown): void {
      for (const h of this.handlers) h.onEvent(event)
    }
  }
  const mockGetAgentWs = (): MockWs => MockWs.last()
  return { MockWs, mockGetAgentWs }
})

// jsdom 无布局测量：mock useVirtualizer 渲染全部消息，避免虚拟化在测试环境剔除 DOM。
vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('@tanstack/react-virtual')
  return {
    ...actual,
    useVirtualizer: (opts: {
      count: number
      getScrollElement: () => HTMLElement | null
      estimateSize: (i: number) => number
      measureElement?: (el: Element) => void
      overscan?: number
    }) => {
      const items = Array.from({ length: opts.count }, (_, i) => ({
        index: i,
        start: i * 100,
        size: 100,
        key: String(i),
        measureElement: (el: Element | null) => opts.measureElement?.(el as Element),
      }))
      return {
        getVirtualItems: () => items,
        getTotalSize: () => opts.count * 100,
        measureElement: (el: Element) => opts.measureElement?.(el) ?? undefined,
      }
    },
  }
})

vi.mock('../src/services/agent-ws', () => ({
  AgentWsClient: MockWs,
  getAgentWs: mockGetAgentWs,
}))

vi.mock('../src/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/api')>()
  return {
    ...actual,
    llmHubApi: {
      listPresets: vi.fn(async () => []),
      snapshot: vi.fn(async () => ({ providers: [], models: [], activeModelId: null })),
      activateModel: vi.fn(async () => ({})),
    },
    sessionsApi: {
      updateMeta: vi.fn(async () => ({})),
    },
    pluginHubApi: {
      list: vi.fn(async () => []),
    },
  }
})

describe('ChatPage', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    localStorage.setItem(
      'waw.auth',
      JSON.stringify({ token: 'T', refreshToken: 'R', user: { userId: 'u', email: 'user@x.com' } }),
    )
    MockWs.instance = null
    MockWs.last().sent = []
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
    const input = screen.getByPlaceholderText(/\/goal/) as HTMLTextAreaElement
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

  it('重新生成发送 regenerate，并裁掉上一轮助手', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText(/\/goal/), { target: { value: '你好' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(MockWs.last().sent[0]).toMatchObject({ type: 'run' }))
    MockWs.last().emit({
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: 's1', requestId: 'r1' },
      callId: 'session',
      requestId: 'r1',
    })
    MockWs.last().emit({ type: 'token', text: '半截', requestId: 'r1' })
    MockWs.last().emit({ type: 'done', requestId: 'r1' })
    await waitFor(() => {
      const btn = screen.getByRole('button', { name: '重新生成' }) as HTMLButtonElement
      expect(btn.disabled).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
    await waitFor(() =>
      expect(MockWs.last().sent.some((m) => (m as { type?: string }).type === 'regenerate')).toBe(
        true,
      ),
    )
    expect(MockWs.last().sent.at(-1)).toMatchObject({ type: 'regenerate', sessionId: 's1' })
  })

  it('上下键翻阅已发送的输入（含 slash）', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    const input = screen.getByPlaceholderText(/\/goal/) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '/goal 修好它' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(input.value).toBe(''))
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    await waitFor(() => expect(input.value).toBe('/goal 修好它'))
  })

  it('激活态下中断按钮发送 interrupt', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText(/\/goal/), { target: { value: 'hi' } })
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
    MockWs.last().emit({ type: 'thinking', text: '先想一步', requestId: 'r1' })
    await waitFor(() => expect(screen.getByText('思考中')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '中断' }))

    await waitFor(() => expect(MockWs.last().sent).toHaveLength(2))
    expect(MockWs.last().sent[1]).toMatchObject({
      type: 'interrupt',
      requestId: 'r1',
      sessionId: 's1',
    })
    await waitFor(() => expect(screen.queryByText('思考中')).toBeNull())
    expect(screen.getByText('思考')).toBeTruthy()
  })

  it('memory_sync 恢复历史；checkpoint 显示续联按钮', async () => {
    sessionStorage.setItem('waw.sessionId', 's-restore')
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    await waitFor(() =>
      expect(MockWs.last().sent.some((m) => (m as { type: string }).type === 'sync')).toBe(true),
    )
    MockWs.last().emit({
      type: 'memory_sync',
      sessionId: 's-restore',
      messages: [
        { id: '1', role: 'user', text: '上次的问题', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: '2', role: 'assistant', text: '上次的回答', createdAt: '2026-01-01T00:00:01.000Z' },
      ],
      checkpoint: {
        requestId: 'r-old',
        status: 'interrupted',
        updatedAt: '2026-01-01T00:00:02.000Z',
      },
      sessionMeta: {
        usedTokens: 4200,
        limitTokens: 128000,
        thresholdTokens: 100000,
        compressed: false,
      },
    })
    await waitFor(() => expect(screen.getByText('上次的问题')).toBeTruthy())
    expect(screen.getByText('上次的回答')).toBeTruthy()
    expect(screen.getByText('上下文')).toBeTruthy()
    expect(screen.getByText(/4k \/ 128k/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '继续' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续' }))
    await waitFor(() =>
      expect(MockWs.last().sent.some((m) => (m as { type: string }).type === 'resume')).toBe(true),
    )
  })

  it('memory_sync 含 active goal 时在对话页展示 Goal 状态条', async () => {
    sessionStorage.setItem('waw.sessionId', 's-goal-bar')
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    MockWs.last().emit({
      type: 'memory_sync',
      sessionId: 's-goal-bar',
      messages: [],
      goal: {
        objective: '收口商城体系',
        status: 'active',
        startedAt: 't',
        updatedAt: 't',
        tokensUsed: 0,
        timeUsedSeconds: 0,
        iterationCount: 1,
      },
    })
    await waitFor(() => expect(screen.getByTestId('goal-status-bar')).toBeTruthy())
    expect(screen.getByTestId('goal-status-bar').textContent).toContain('异常暂停')
    expect(screen.getByTestId('goal-status-bar').textContent).toContain('收口商城体系')
    expect(screen.getByRole('button', { name: '恢复' })).toBeTruthy()
  })

  it('memory_sync 含 blocks 时还原工具卡片', async () => {
    sessionStorage.setItem('waw.sessionId', 's-blocks')
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    await waitFor(() =>
      expect(MockWs.last().sent.some((m) => (m as { type: string }).type === 'sync')).toBe(true),
    )
    MockWs.last().emit({
      type: 'memory_sync',
      sessionId: 's-blocks',
      messages: [
        {
          id: '1',
          role: 'assistant',
          text: '前文后文',
          createdAt: '2026-01-01T00:00:00.000Z',
          blocks: [
            { kind: 'text', text: '前文' },
            {
              kind: 'tool',
              run: {
                callId: 'c1',
                tool: 'shell::exec',
                args: { description: '查目录', command: 'ls' },
                status: 'success',
                startedAt: 1,
                finishedAt: 2,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({ exitCode: 0, stdout: 'ok\n', stderr: '' }),
                    },
                  ],
                },
              },
            },
            { kind: 'text', text: '后文' },
          ],
        },
      ],
      checkpoint: null,
    })
    await waitFor(() => expect(screen.getByText('前文')).toBeTruthy())
    expect(screen.getByText('后文')).toBeTruthy()
    expect(screen.getByText('查目录')).toBeTruthy()
    expect(screen.queryByText(/🔧 shell_exec/)).toBeNull()
  })

  it('memory_sync legacy 🔧 文本解析为工具卡片', async () => {
    sessionStorage.setItem('waw.sessionId', 's-legacy')
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    MockWs.last().emit({
      type: 'memory_sync',
      sessionId: 's-legacy',
      messages: [
        {
          id: '1',
          role: 'assistant',
          text: '开始\n🔧 shell_exec({"description":"列目录","command":"ls"})\n→ exit 0 · ok',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      checkpoint: null,
    })
    await waitFor(() => expect(screen.getByText('开始')).toBeTruthy())
    expect(screen.getByText('列目录')).toBeTruthy()
    expect(screen.queryByText(/🔧 shell_exec/)).toBeNull()
  })

  it('tool_call / tool_result 渲染工具执行卡片而非 markdown 行内文本', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText(/\/goal/), { target: { value: 'run shell' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(MockWs.last().sent).toHaveLength(1))

    MockWs.last().emit({
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: 's1', requestId: 'r1' },
      callId: 'session',
      requestId: 'r1',
    })
    MockWs.last().emit({ type: 'token', text: '先说', requestId: 'r1' })
    MockWs.last().emit({
      type: 'tool_call',
      tool: 'shell::exec',
      args: { description: '查输出', command: 'echo hi' },
      callId: 'c1',
      requestId: 'r1',
    })
    await waitFor(() => expect(screen.getByText('查输出')).toBeTruthy())
    expect(screen.getByText('先说')).toBeTruthy()
    expect(screen.queryByText('工具执行 · 1')).toBeNull()
    expect(screen.queryByText(/Shell 执行/)).toBeNull()

    MockWs.last().emit({
      type: 'tool_result',
      callId: 'c1',
      requestId: 'r1',
      result: {
        content: [
          { type: 'text', text: JSON.stringify({ exitCode: 0, stdout: 'hi\n', stderr: '' }) },
        ],
        isError: false,
      },
    })
    await waitFor(() => expect(screen.getByText('完成')).toBeTruthy())
    expect(screen.queryByText('stdout')).toBeNull()

    fireEvent.click(screen.getByText('查输出'))
    fireEvent.click(screen.getByText('结果'))
    await waitFor(() => expect(screen.getByText('exit 0')).toBeTruthy())
    expect(screen.getByText('stdout')).toBeTruthy()
    expect(screen.getByText('hi')).toBeTruthy()
  })

  it('run_timing 不提前结束 running，done 后才恢复发送按钮', async () => {
    const { ChatPage } = await import('../src/pages/ChatPage')
    render(<ChatPage />)
    await waitFor(() => expect(screen.getByText('已连接')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText(/\/goal/), { target: { value: '测' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(MockWs.last().sent).toHaveLength(1))

    MockWs.last().emit({
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: 's1', requestId: 'r1' },
      callId: 'session',
      requestId: 'r1',
    })
    MockWs.last().emit({
      type: 'run_started',
      requestId: 'r1',
      startedAt: new Date().toISOString(),
    })
    MockWs.last().emit({ type: 'token', text: '流', requestId: 'r1' })
    // 乱序/过早的 run_timing 不得结束 running
    MockWs.last().emit({
      type: 'run_timing',
      requestId: 'r1',
      elapsedMs: 1200,
      endedAt: new Date().toISOString(),
    })
    await waitFor(() => expect(screen.getByText('流')).toBeTruthy())
    expect(screen.getByRole('button', { name: '中断' })).toBeTruthy()

    MockWs.last().emit({ type: 'done', requestId: 'r1' })
    await waitFor(() => expect(screen.getByRole('button', { name: '发送' })).toBeTruthy())
  })
})
