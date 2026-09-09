// 会话 store 测试：dispatchEvent 事件序列（流式/工具/HITL/中断）与展开/重置辅助。
// 独立 CLI 形态：运行态由 run-controller 直驱（runStarted/runFinished），不再有平台事件。
import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentStreamEvent, ToolDefinition } from '@waw/shared-types'
import { resetChatStoreForTest, useChatStore } from '../src/state/chat-store.js'

const ev = (e: Record<string, unknown>): AgentStreamEvent => e as AgentStreamEvent

function dispatch(events: Array<Record<string, unknown>>): void {
  for (const e of events) useChatStore.getState().dispatchEvent(ev(e))
}

function lastBlock() {
  const blocks = useChatStore.getState().finalized
  return blocks[blocks.length - 1]
}

beforeEach(() => {
  resetChatStoreForTest()
})

describe('运行态（run-controller 直驱）', () => {
  it('runStarted → busy/requestId；runFinished 复位', () => {
    useChatStore.getState().runStarted('r1')
    const state = useChatStore.getState()
    expect(state.busy).toBe(true)
    expect(state.requestId).toBe('r1')
    useChatStore.getState().runFinished()
    const after = useChatStore.getState()
    expect(after.busy).toBe(false)
    expect(after.requestId).toBeNull()
  })

  it('平台事件（run_started/queued/memory_sync 等）走 default 分支不产生状态', () => {
    dispatch([
      { type: 'run_started', requestId: 'r1', limitTokens: 1000 },
      { type: 'queued' },
      { type: 'memory_sync', messages: [{ id: 'm1', role: 'user', text: 'x' }] },
      { type: 'context_stats', usedTokens: 1, limitTokens: 2 },
      { type: 'run_ended' },
    ])
    const state = useChatStore.getState()
    expect(state.busy).toBe(false)
    expect(state.finalized).toHaveLength(0)
  })
})

describe('流式主循环', () => {
  it('token 累积流式尾巴，done 固化为 agent 块并复位', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([{ type: 'token', text: '你好' }, { type: 'token', text: '，世界' }, { type: 'done' }])
    const state = useChatStore.getState()
    expect(state.agentText).toBe('')
    expect(state.busy).toBe(false)
    expect(lastBlock()).toMatchObject({ kind: 'agent', text: '你好，世界' })
  })

  it('thinking 与 token 混排时固化顺序：thinking 在前，agent 在后', () => {
    dispatch([{ type: 'thinking', text: '思考…' }, { type: 'token', text: '答' }, { type: 'done' }])
    const state = useChatStore.getState()
    expect(state.finalized.map((b) => b.kind)).toEqual(['thinking', 'agent'])
  })
})

describe('工具事件', () => {
  it('tool_call→tool_result 固化完整工具块；tools 目录提供 description', () => {
    const tools: ToolDefinition[] = [
      { name: 'shell::exec', description: '执行 shell 命令' } as ToolDefinition,
    ]
    useChatStore.getState().setTools(tools)
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: { command: 'pnpm -v' } },
      {
        type: 'tool_result',
        callId: 'c1',
        result: { content: [{ type: 'text', text: '7.5.0' }], isError: false },
      },
      { type: 'done' },
    ])
    const state = useChatStore.getState()
    const toolBlocks = state.finalized.filter((b) => b.kind === 'tool')
    expect(toolBlocks).toHaveLength(1)
    expect(toolBlocks[0]).toMatchObject({
      id: 'c1',
      tool: 'shell::exec',
      description: '执行 shell 命令',
      status: 'ok',
      summary: 'pnpm -v',
      output: '7.5.0',
    })
    expect((toolBlocks[0] as { elapsedMs?: number }).elapsedMs).toBeGreaterThanOrEqual(0)
  })

  it('tool_call 从 tools 目录填充工具源插件（pluginId/pluginName）；无源字段不填充', () => {
    useChatStore.getState().setTools([
      {
        name: 'greet',
        inputSchema: { type: 'object', properties: {} },
        source: 'mcp',
        pluginId: 'p1',
        pluginName: 'demo',
      },
      { name: 'echo', inputSchema: { type: 'object', properties: {} } },
    ] as ToolDefinition[])
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'greet', args: {} },
      { type: 'tool_call', callId: 'c2', tool: 'echo', args: {} },
    ])
    const state = useChatStore.getState()
    expect(state.activeTool?.id).toBe('c2')
    expect(state.activeTool?.pluginId).toBeUndefined()
    expect(state.activeTool?.pluginName).toBeUndefined()
    // 前一个被中断收尾进 finalized，仍带源字段
    const tools = state.finalized.filter((b) => b.kind === 'tool')
    expect(tools[0]).toMatchObject({ tool: 'greet', pluginId: 'p1', pluginName: 'demo' })
  })

  it('连续工具块之间自动加分割线标记（用户设定）', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: {} },
      {
        type: 'tool_result',
        callId: 'c1',
        result: { content: [{ type: 'text', text: 'a' }], isError: false },
      },
      { type: 'tool_call', callId: 'c2', tool: 'fs::read_file', args: { path: 'q' } },
      {
        type: 'tool_result',
        callId: 'c2',
        result: { content: [{ type: 'text', text: 'b' }], isError: false },
      },
    ])
    const state = useChatStore.getState()
    const tools = state.finalized.filter((b) => b.kind === 'tool')
    expect((tools[1] as { separatorBefore?: boolean }).separatorBefore).toBe(true)
    expect((tools[0] as { separatorBefore?: boolean }).separatorBefore).toBeUndefined()
  })

  it('新 tool_call 到来时未收尾的 activeTool 按 error 收尾', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: {} },
      { type: 'tool_call', callId: 'c2', tool: 'fs::read_file', args: {} },
    ])
    const state = useChatStore.getState()
    const tools = state.finalized.filter((b) => b.kind === 'tool')
    expect(tools[0]).toMatchObject({ tool: 'shell::exec', status: 'error' })
    expect(state.activeTool).toMatchObject({ id: 'c2' })
  })

  it('tool_result isError → status error', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: {} },
      {
        type: 'tool_result',
        callId: 'c1',
        result: { content: [{ type: 'text', text: 'boom' }], isError: true },
      },
    ])
    expect(lastBlock()).toMatchObject({ kind: 'tool', status: 'error', output: 'boom' })
  })
})

describe('HITL', () => {
  it('human_in_the_loop 挂起 activeHitl，respondHitlLocally 落块并收起', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([
      {
        type: 'human_in_the_loop',
        callId: 'h1',
        prompt: '允许执行？',
        kind: 'shell_approval',
        shell: { command: 'Remove-Item -Recurse x', matchedRule: 'Remove-Item -Recurse *' },
      },
    ])
    expect(useChatStore.getState().activeHitl).toMatchObject({
      callId: 'h1',
      kind: 'shell_approval',
      command: 'Remove-Item -Recurse x',
    })
    useChatStore.getState().respondHitlLocally('approve')
    const state = useChatStore.getState()
    expect(state.activeHitl).toBeNull()
    expect(lastBlock()).toMatchObject({
      kind: 'hitl',
      answer: 'approve',
      command: 'Remove-Item -Recurse x',
    })
  })
})

describe('中断与错误', () => {
  it('interrupted 收尾 activeTool 并复位 busy', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: {} },
      { type: 'interrupted' },
    ])
    const state = useChatStore.getState()
    expect(state.busy).toBe(false)
    expect(state.activeTool).toBeNull()
    const tools = state.finalized.filter((b) => b.kind === 'tool')
    expect(tools[0]).toMatchObject({ status: 'error' })
    expect(lastBlock()).toMatchObject({ kind: 'system' })
  })

  it('error 事件落 system error 块并复位 busy', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([{ type: 'error', message: 'LLM 请求超时' }])
    const state = useChatStore.getState()
    expect(state.busy).toBe(false)
    expect(lastBlock()).toMatchObject({ kind: 'system', level: 'error', text: '✗ LLM 请求超时' })
  })
})

describe('resume hydrate（本地会话快照）', () => {
  it('setSessionMeta 重挂载重置滚动流；hydrateBlocks 一次性替换 finalized', () => {
    useChatStore.getState().addUserText('旧内容')
    useChatStore.getState().setSessionMeta({ title: '恢复的会话' })
    let state = useChatStore.getState()
    expect(state.sessionTitle).toBe('恢复的会话')
    expect(state.generation).toBe(1)
    expect(state.finalized).toHaveLength(0)
    useChatStore.getState().hydrateBlocks([
      { id: 'b1', kind: 'user', ts: 1, text: '历史问题' },
      { id: 'b2', kind: 'agent', ts: 2, text: '历史回答' },
    ])
    state = useChatStore.getState()
    expect(state.hydrated).toBe(true)
    expect(state.finalized.map((b) => b.kind)).toEqual(['user', 'agent'])
  })

  it('setSessionTitle 仅变化时更新（persist 每轮调用，防抖不重挂载）', () => {
    useChatStore.getState().setSessionTitle('标题 A')
    expect(useChatStore.getState().sessionTitle).toBe('标题 A')
    const gen = useChatStore.getState().generation
    useChatStore.getState().setSessionTitle('标题 A')
    expect(useChatStore.getState().generation).toBe(gen)
    useChatStore.getState().setSessionTitle('标题 B')
    expect(useChatStore.getState().sessionTitle).toBe('标题 B')
  })
})

describe('置顶与折叠生命周期（发送后置顶实况、完成后折叠存根、展开懒加载）', () => {
  it('空闲发送置顶本条且交换实况；运行中插队消息开新实况交换、不抢钉', () => {
    useChatStore.getState().addUserText('first')
    const s = useChatStore.getState()
    const first = s.pinnedUserId
    expect(first).toBeTruthy()
    expect(first && s.exchangeView[first]).toBe(-1)
    useChatStore.getState().runStarted('r1')
    useChatStore.getState().addUserText('queued')
    const after = useChatStore.getState()
    expect(after.pinnedUserId).toBe(first)
    expect(Object.values(after.exchangeView)).toEqual([-1, -1])
  })

  it('runFinished 解钉回底并折叠本交换（存根化）', () => {
    useChatStore.getState().addUserText('q')
    const head = useChatStore.getState().pinnedUserId!
    useChatStore.getState().scrollViewport(9, 100)
    useChatStore.getState().runFinished()
    const s = useChatStore.getState()
    expect(s.pinnedUserId).toBeNull()
    expect(s.scrollOffset).toBe(0)
    expect(s.exchangeView[head]).toBe(0)
  })

  it('toggleExchange 折叠↔展开首屏一页；loadMoreExchange 增载；折叠/实况不增载', () => {
    useChatStore.getState().addUserText('q')
    const head = useChatStore.getState().pinnedUserId!
    useChatStore.getState().toggleExchange(head, 20) // 实况 → 折叠
    expect(useChatStore.getState().exchangeView[head]).toBe(0)
    useChatStore.getState().toggleExchange(head, 20) // 折叠 → 展开一页
    expect(useChatStore.getState().exchangeView[head]).toBe(20)
    useChatStore.getState().loadMoreExchange(head, 240)
    expect(useChatStore.getState().exchangeView[head]).toBe(260)
    useChatStore.getState().toggleExchange(head, 20) // 展开 → 折叠
    useChatStore.getState().loadMoreExchange(head, 240) // 折叠态不增载
    expect(useChatStore.getState().exchangeView[head]).toBe(0)
  })

  it('setExchangeSummary 回填存根摘要；切会话清空', () => {
    useChatStore.getState().addUserText('q')
    const head = useChatStore.getState().pinnedUserId!
    useChatStore.getState().setExchangeSummary(head, 'did things')
    expect(useChatStore.getState().exchangeSummaries[head]).toBe('did things')
    useChatStore.getState().setSessionMeta({ title: 'x' })
    expect(useChatStore.getState().exchangeSummaries).toEqual({})
  })

  it('切会话与 /clear 解除置顶并清空交换视图', () => {
    useChatStore.getState().addUserText('q')
    expect(useChatStore.getState().pinnedUserId).not.toBeNull()
    useChatStore.getState().setSessionMeta({ title: 'x' })
    expect(useChatStore.getState().pinnedUserId).toBeNull()
    expect(useChatStore.getState().exchangeView).toEqual({})
    useChatStore.getState().addUserText('q2')
    useChatStore.getState().clearView()
    expect(useChatStore.getState().pinnedUserId).toBeNull()
    expect(useChatStore.getState().exchangeView).toEqual({})
  })
})

describe('视口滚动（全屏 alt-screen：offset 0 = 跟随最新）', () => {
  it('scrollViewport 向上回看、向下回退，钳制 [0, maxOffset]', () => {
    const s = useChatStore.getState()
    s.scrollViewport(3, 100)
    expect(useChatStore.getState().scrollOffset).toBe(3)
    s.scrollViewport(2, 100)
    expect(useChatStore.getState().scrollOffset).toBe(5)
    s.scrollViewport(-10, 100)
    expect(useChatStore.getState().scrollOffset).toBe(0)
    s.scrollViewport(999, 10)
    expect(useChatStore.getState().scrollOffset).toBe(10)
  })

  it('addUserText 发消息即回底；scrollToBottom 恢复跟随', () => {
    useChatStore.getState().scrollViewport(20, 100)
    useChatStore.getState().addUserText('back to bottom')
    expect(useChatStore.getState().scrollOffset).toBe(0)
    useChatStore.getState().scrollViewport(7, 100)
    useChatStore.getState().scrollToBottom()
    expect(useChatStore.getState().scrollOffset).toBe(0)
  })

  it('切会话与 /clear 重置滚动', () => {
    useChatStore.getState().scrollViewport(9, 100)
    useChatStore.getState().setSessionMeta({ title: 'next' })
    expect(useChatStore.getState().scrollOffset).toBe(0)
    useChatStore.getState().scrollViewport(9, 100)
    useChatStore.getState().clearView()
    expect(useChatStore.getState().scrollOffset).toBe(0)
  })
})

describe('expandLastToolOutput（Ctrl+O，视口内追加完整输出）', () => {
  it('把最近工具完整输出追加为 system 块并标记 expanded', () => {
    useChatStore.getState().runStarted('r1')
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: {} },
      {
        type: 'tool_result',
        callId: 'c1',
        result: { content: [{ type: 'text', text: '完整输出' }], isError: false },
      },
    ])
    useChatStore.getState().expandLastToolOutput()
    const state = useChatStore.getState()
    const tools = state.finalized.filter((b) => b.kind === 'tool')
    expect((tools[0] as { expanded: boolean }).expanded).toBe(true)
    expect(lastBlock()).toMatchObject({ kind: 'system' })
    expect(lastBlock()?.kind === 'system' && lastBlock()?.text.includes('full output')).toBe(true)
  })

  it('重复展开提示已展开过', () => {
    dispatch([
      { type: 'tool_call', callId: 'c1', tool: 'shell::exec', args: {} },
      {
        type: 'tool_result',
        callId: 'c1',
        result: { content: [{ type: 'text', text: 'x' }], isError: false },
      },
    ])
    useChatStore.getState().expandLastToolOutput()
    useChatStore.getState().expandLastToolOutput()
    expect(lastBlock()).toMatchObject({ kind: 'system', text: 'Tool output already expanded' })
  })

  it('输出已释放的块给出提示而不是空块', () => {
    useChatStore.setState({
      finalized: [
        {
          id: 'c-old',
          kind: 'tool',
          ts: 1,
          tool: 'shell::exec',
          status: 'ok',
          startedAt: 1,
          expanded: false,
          outputReleased: true,
        },
      ],
    })
    useChatStore.getState().expandLastToolOutput()
    expect(lastBlock()?.kind === 'system' && lastBlock()?.text.includes('released')).toBe(true)
  })

  it('没有工具块时提示无可展开项', () => {
    useChatStore.getState().expandLastToolOutput()
    expect(lastBlock()).toMatchObject({ kind: 'system', text: 'No expandable tool output' })
  })
})
