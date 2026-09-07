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

describe('expandLastToolOutput（Ctrl+O，Static append-only 契约）', () => {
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
    expect(lastBlock()?.kind === 'system' && lastBlock()?.text.includes('完整输出')).toBe(true)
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
    expect(lastBlock()).toMatchObject({ kind: 'system', text: '该工具输出已展开过' })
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
    expect(lastBlock()?.kind === 'system' && lastBlock()?.text.includes('已释放')).toBe(true)
  })

  it('没有工具块时提示无可展开项', () => {
    useChatStore.getState().expandLastToolOutput()
    expect(lastBlock()).toMatchObject({ kind: 'system', text: '没有可展开的工具输出' })
  })
})
