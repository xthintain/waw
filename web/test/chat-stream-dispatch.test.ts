import type { Dispatch, SetStateAction } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CheckpointSummary, SessionMessage } from '@waw/shared-types'
import {
  dispatchChatStreamEvent,
  discoverWorkflowRunFromToolResult,
  messagesFromSession,
  type ChatStreamCtx,
  type ChatUiMessage,
} from '../src/lib/chat-stream-dispatch'
import { bindRequestToSession, resetLiveRunRegistry } from '../src/lib/live-run-registry'
import { resetLiveRunsStore, useLiveRunsStore } from '../src/stores/live-runs.store'
import { useWorkflowRunStore } from '../src/stores/workflow-run.store'

function createCtx(messages: ChatUiMessage[]): ChatStreamCtx {
  const setMessages: Dispatch<SetStateAction<ChatUiMessage[]>> = (next) => {
    if (typeof next === 'function') {
      messages.splice(0, messages.length, ...next(messages))
      return
    }
    messages.splice(0, messages.length, ...next)
  }

  return {
    sessionIdRef: { current: 's-current' },
    runStartedAt: { current: null },
    llm: { selected: null, applySessionMeta: vi.fn() },
    setActiveSessionId: vi.fn(),
    bumpSessionList: vi.fn(),
    setMessages,
    setSessionLoading: vi.fn(),
    setCheckpoint: vi.fn((_v: CheckpointSummary | null) => undefined),
    setRunStatus: vi.fn(),
    setBusy: vi.fn(),
    setActiveRequestId: vi.fn(),
    setPendingHtl: vi.fn(),
    applySessionMessages: vi.fn((_list: SessionMessage[]) => undefined),
    setHistoryMeta: vi.fn(),
  }
}

describe('chat-stream-dispatch workflow_run discovery', () => {
  beforeEach(() => {
    resetLiveRunRegistry()
    useWorkflowRunStore.setState({ activeBySession: {} })
  })

  it('解析 agent-service workflow_run 的 JSON 文本结果', () => {
    const result = {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ id: 'run-1', sessionId: 's-1', status: 'queued' }, null, 2),
        },
      ],
    }

    expect(discoverWorkflowRunFromToolResult(result, null)).toEqual({
      runId: 'run-1',
      sessionId: 's-1',
    })
  })

  it('workflow_run tool_result 到达时写入当前会话 activeRunId', () => {
    const messages: ChatUiMessage[] = [
      { id: 'm1', role: 'assistant', text: '', requestId: 'r1', streaming: true },
    ]
    const ctx = createCtx(messages)

    dispatchChatStreamEvent(
      {
        type: 'tool_call',
        tool: 'workflow::run',
        args: { sessionId: 's-tool' },
        callId: 'c1',
        requestId: 'r1',
      },
      ctx,
    )
    dispatchChatStreamEvent(
      {
        type: 'tool_result',
        callId: 'c1',
        requestId: 'r1',
        result: {
          content: [{ type: 'json', json: { id: 'run-2', status: 'queued' } }],
        },
      },
      ctx,
    )

    expect(useWorkflowRunStore.getState().activeBySession['s-tool']).toBe('run-2')
  })

  it('workflow_fill_run tool_result 同样挂上进度轨', () => {
    const messages: ChatUiMessage[] = [
      { id: 'm1', role: 'assistant', text: '', requestId: 'r2', streaming: true },
    ]
    const ctx = createCtx(messages)
    ctx.sessionIdRef.current = 's-fill'

    dispatchChatStreamEvent(
      {
        type: 'tool_call',
        tool: 'workflow::fill_run',
        args: { fills: {} },
        callId: 'c2',
        requestId: 'r2',
      },
      ctx,
    )
    dispatchChatStreamEvent(
      {
        type: 'tool_result',
        callId: 'c2',
        requestId: 'r2',
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                id: 'run-fill',
                sessionId: 's-fill',
                status: 'running',
              }),
            },
          ],
        },
      },
      ctx,
    )

    expect(useWorkflowRunStore.getState().activeBySession['s-fill']).toBe('run-fill')
  })
})

describe('context_stats during run', () => {
  beforeEach(() => {
    resetLiveRunRegistry()
    resetLiveRunsStore()
  })

  function lastStatus(
    setRunStatus: ReturnType<typeof vi.fn>,
    prev: Record<string, unknown> | null = null,
  ) {
    const arg = setRunStatus.mock.calls.at(-1)?.[0]
    return typeof arg === 'function' ? arg(prev) : arg
  }

  it('run_started 以服务端 limitTokens 冻结，不被本地 128k 占位覆盖', () => {
    const ctx = createCtx([])
    bindRequestToSession('r1', 's-current')
    useLiveRunsStore.getState().setContext('s-current', {
      usedTokens: 10,
      limitTokens: 128000,
      thresholdTokens: 100000,
      compressed: false,
      elapsedMs: 0,
      running: false,
    })
    dispatchChatStreamEvent(
      {
        type: 'run_started',
        requestId: 'r1',
        startedAt: new Date().toISOString(),
        sessionId: 's-current',
        limitTokens: 1_000_000,
        thresholdTokens: 800000,
      },
      ctx,
    )
    expect(useLiveRunsStore.getState().getContext('s-current')).toMatchObject({
      limitTokens: 1_000_000,
      thresholdTokens: 800000,
      running: true,
    })
    expect(ctx.runStartedAt.current).not.toBeNull()
  })

  it('run 进行中仅更新 usedTokens，limit/threshold 保持 run 开始快照', () => {
    const ctx = createCtx([])
    bindRequestToSession('r1', 's-current')
    const setRunStatus = ctx.setRunStatus as ReturnType<typeof vi.fn>
    dispatchChatStreamEvent(
      {
        type: 'run_started',
        requestId: 'r1',
        startedAt: new Date().toISOString(),
        sessionId: 's-current',
        limitTokens: 128000,
        thresholdTokens: 100000,
      },
      ctx,
    )
    dispatchChatStreamEvent(
      {
        type: 'context_stats',
        requestId: 'r1',
        sessionId: 's-current',
        usedTokens: 1200,
        limitTokens: 128000,
        thresholdTokens: 100000,
        compressed: false,
      },
      ctx,
    )
    dispatchChatStreamEvent(
      {
        type: 'context_stats',
        requestId: 'r1',
        sessionId: 's-current',
        usedTokens: 1500,
        limitTokens: 1_000_000,
        thresholdTokens: 900000,
        compressed: true,
      },
      ctx,
    )
    const last = lastStatus(setRunStatus, {
      usedTokens: 1200,
      limitTokens: 128000,
      thresholdTokens: 100000,
      compressed: false,
      elapsedMs: 100,
      running: true,
    })
    expect(last).toMatchObject({
      usedTokens: 1500,
      limitTokens: 128000,
      thresholdTokens: 100000,
      compressed: false,
      running: true,
    })
  })

  it('尚无本地快照时 context_stats 用服务端窗口初始化，而不是丢弃', () => {
    const ctx = createCtx([])
    bindRequestToSession('r1', 's-current')
    const setRunStatus = ctx.setRunStatus as ReturnType<typeof vi.fn>
    dispatchChatStreamEvent(
      {
        type: 'context_stats',
        requestId: 'r1',
        sessionId: 's-current',
        usedTokens: 173000,
        limitTokens: 1_000_000,
        thresholdTokens: 800000,
        compressed: false,
      },
      ctx,
    )
    expect(lastStatus(setRunStatus, null)).toMatchObject({
      usedTokens: 173000,
      limitTokens: 1_000_000,
      thresholdTokens: 800000,
      running: true,
    })
  })

  it('run 结束后 context_stats 仍保持本轮已冻结窗口', () => {
    const ctx = createCtx([])
    bindRequestToSession('r1', 's-current')
    const setRunStatus = ctx.setRunStatus as ReturnType<typeof vi.fn>
    dispatchChatStreamEvent(
      {
        type: 'run_started',
        requestId: 'r1',
        startedAt: new Date().toISOString(),
        sessionId: 's-current',
        limitTokens: 128000,
        thresholdTokens: 100000,
      },
      ctx,
    )
    dispatchChatStreamEvent(
      {
        type: 'context_stats',
        requestId: 'r1',
        sessionId: 's-current',
        usedTokens: 4200,
        limitTokens: 1_000_000,
        thresholdTokens: 900000,
        compressed: true,
      },
      ctx,
    )
    const last = lastStatus(setRunStatus, {
      usedTokens: 1200,
      limitTokens: 128000,
      thresholdTokens: 100000,
      compressed: false,
      elapsedMs: 5000,
      running: false,
    })
    expect(last).toMatchObject({
      usedTokens: 4200,
      limitTokens: 128000,
      thresholdTokens: 100000,
      compressed: false,
    })
  })
})

describe('chat-stream-dispatch plan_updated', () => {
  it('同步 plan-store', async () => {
    const { syncPlanFromServer, readPlan } = await import('../src/lib/slash/plan-store')
    syncPlanFromServer('s1', null)
    const messages: ChatUiMessage[] = []
    const ctx = createCtx(messages)
    dispatchChatStreamEvent(
      {
        type: 'plan_updated',
        sessionId: 's-current',
        plan: {
          id: 'p1',
          sessionId: 's-current',
          kind: 'project',
          title: 'T',
          objective: 'o',
          status: 'active',
          todos: [],
          planDir: '.waw/plans/p1',
          createdAt: 't',
          updatedAt: 't',
        },
      },
      ctx,
    )
    expect(readPlan()?.id).toBe('p1')
  })
})

describe('messagesFromSession', () => {
  it('过滤历史 [workflow:…] 用户气泡，避免正文被污染', () => {
    const list: SessionMessage[] = [
      {
        id: '1',
        role: 'user',
        text: '帮我看黄金',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: '2',
        role: 'assistant',
        text: '好的',
        createdAt: '2026-01-01T00:00:01.000Z',
      },
      {
        id: '3',
        role: 'user',
        text: '[workflow:abc] 数据采集成功…',
        createdAt: '2026-01-01T00:00:02.000Z',
      },
    ]
    const ui = messagesFromSession(list)
    expect(ui.map((m) => m.text)).toEqual(['帮我看黄金', '好的'])
  })
})

describe('memory_sync activeRun 重连还原半截回复', () => {
  beforeEach(() => {
    resetLiveRunRegistry()
    resetLiveRunsStore()
  })

  function ctxWithSessionApply(messages: ChatUiMessage[]): ChatStreamCtx {
    const ctx = createCtx(messages)
    ctx.applySessionMessages = (list) => {
      messages.splice(0, messages.length, ...messagesFromSession(list))
    }
    return ctx
  }

  function lastStatus(
    setRunStatus: ReturnType<typeof vi.fn>,
    prev: Record<string, unknown> | null = null,
  ) {
    const arg = setRunStatus.mock.calls.at(-1)?.[0]
    return typeof arg === 'function' ? arg(prev) : arg
  }

  it('用 activeRun.text/blocks 填流式气泡，而不是空气泡', () => {
    const messages: ChatUiMessage[] = []
    const ctx = ctxWithSessionApply(messages)
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [
          {
            id: 'u1',
            role: 'user',
            text: '继续',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        checkpoint: null,
        activeRun: {
          requestId: 'r-live',
          text: '正确应是 Tab2 diamond',
          blocks: [{ kind: 'text', text: '正确应是 Tab2 diamond' }],
        },
      },
      ctx,
    )
    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({
      id: 'in-progress:r-live',
      requestId: 'r-live',
      streaming: true,
      text: '正确应是 Tab2 diamond',
    })
    expect(ctx.setBusy).toHaveBeenCalledWith(true)
  })

  it('已有 in-progress 草稿时不重复插入，并采纳更新的快照', () => {
    const messages: ChatUiMessage[] = []
    const ctx = ctxWithSessionApply(messages)
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [
          {
            id: 'u1',
            role: 'user',
            text: '继续',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'in-progress:r-live',
            role: 'assistant',
            text: '正确应是',
            createdAt: '2026-01-01T00:00:01.000Z',
            blocks: [{ kind: 'text', text: '正确应是' }],
          },
        ],
        checkpoint: null,
        activeRun: {
          requestId: 'r-live',
          text: '正确应是 Tab2 diamond',
          blocks: [{ kind: 'text', text: '正确应是 Tab2 diamond' }],
        },
      },
      ctx,
    )
    expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(1)
    expect(messages.at(-1)).toMatchObject({
      id: 'in-progress:r-live',
      requestId: 'r-live',
      streaming: true,
      text: '正确应是 Tab2 diamond',
    })
  })

  it('重连还原后后续 token 追加在同一气泡', () => {
    const messages: ChatUiMessage[] = []
    const ctx = ctxWithSessionApply(messages)
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: null,
        activeRun: {
          requestId: 'r-live',
          text: 'Hello',
          blocks: [{ kind: 'text', text: 'Hello' }],
        },
      },
      ctx,
    )
    dispatchChatStreamEvent({ type: 'token', text: ' world', requestId: 'r-live' }, ctx)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.text).toBe('Hello world')
    expect(messages[0]?.streaming).toBe(true)
  })

  it('retract 撤掉失败请求已经流出的内容', () => {
    const messages: ChatUiMessage[] = []
    const ctx = ctxWithSessionApply(messages)
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: null,
        activeRun: {
          requestId: 'r-live',
          text: '半截答案',
          blocks: [{ kind: 'text', text: '半截答案' }],
        },
      },
      ctx,
    )
    dispatchChatStreamEvent({ type: 'retract', requestId: 'r-live', dropTextChars: 2 }, ctx)
    expect(messages[0]?.text).toBe('半截')
    expect(messages[0]?.streaming).toBe(true)
  })

  it('本地已有流式气泡时仍恢复 activeRequestId / busy，否则无法点中断', () => {
    const messages: ChatUiMessage[] = [
      { id: 'a', role: 'assistant', text: '半截', requestId: 'r-live', streaming: true },
    ]
    const ctx = ctxWithSessionApply(messages)
    ctx.hasLiveStreaming = () => true
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: null,
        activeRun: { requestId: 'r-live', text: '半截' },
      },
      ctx,
    )
    expect(ctx.setActiveRequestId).toHaveBeenCalledWith('r-live')
    expect(ctx.setBusy).toHaveBeenCalledWith(true)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.text).toBe('半截')
  })

  it('本地误判仍在流式但服务端已无 activeRun：必须应用 memory_sync，否则切回空画布', () => {
    const messages: ChatUiMessage[] = [
      { id: 'stale', role: 'assistant', text: '半截', requestId: 'r-old', streaming: true },
    ]
    const ctx = ctxWithSessionApply(messages)
    ctx.hasLiveStreaming = () => true
    const serverMsgs = [
      {
        id: 'u1',
        role: 'user' as const,
        text: '你好',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'a1',
        role: 'assistant' as const,
        text: '完整回复',
        createdAt: '2026-01-01T00:00:01.000Z',
      },
    ]
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: serverMsgs,
        checkpoint: null,
        activeRun: null,
        hasMoreOlder: true,
        totalCount: 10,
      },
      ctx,
    )
    expect(messages.map((m) => m.text)).toEqual(['你好', '完整回复'])
    expect(messages.every((m) => !m.streaming)).toBe(true)
    expect(ctx.setBusy).toHaveBeenCalledWith(false)
    expect(ctx.setActiveRequestId).toHaveBeenCalledWith(null)
    expect(ctx.setSessionLoading).toHaveBeenCalledWith(false)
    expect(ctx.setHistoryMeta).toHaveBeenCalledWith(
      expect.objectContaining({ hasMoreOlder: true, totalCount: 10 }),
    )
  })

  it('刷新重连：activeRun.startedAt 续本轮计时，不从 0 再计', () => {
    const messages: ChatUiMessage[] = []
    const ctx = ctxWithSessionApply(messages)
    const startedAt = new Date(Date.now() - 65_000).toISOString()
    const setRunStatus = ctx.setRunStatus as ReturnType<typeof vi.fn>
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: null,
        activeRun: { requestId: 'r-live', startedAt, text: '半截' },
        sessionMeta: {
          usedTokens: 173000,
          limitTokens: 1_000_000,
          thresholdTokens: 800000,
          compressed: false,
        },
      },
      ctx,
    )
    expect(ctx.runStartedAt.current).toBe(Date.parse(startedAt))
    const status = lastStatus(setRunStatus, {
      usedTokens: 0,
      limitTokens: 128000,
      thresholdTokens: 100000,
      compressed: false,
      elapsedMs: 0,
      running: false,
    })
    expect(status.running).toBe(true)
    expect(status.elapsedMs).toBeGreaterThanOrEqual(65_000)
    expect(status.limitTokens).toBe(1_000_000)
    expect(status.usedTokens).toBe(173000)
    expect(useLiveRunsStore.getState().getContext('s-current')).toMatchObject({
      limitTokens: 1_000_000,
      running: true,
    })
  })

  it('memory_sync 无 activeRun 时清 runStartedAt，避免刷新后空转计时', () => {
    const ctx = ctxWithSessionApply([])
    ctx.runStartedAt.current = Date.now() - 1000
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: null,
        activeRun: null,
        sessionMeta: { usedTokens: 100, limitTokens: 1_000_000, thresholdTokens: 800000 },
      },
      ctx,
    )
    expect(ctx.runStartedAt.current).toBeNull()
    const setRunStatus = ctx.setRunStatus as ReturnType<typeof vi.fn>
    expect(lastStatus(setRunStatus, null)).toMatchObject({
      running: false,
      elapsedMs: 0,
      limitTokens: 1_000_000,
    })
  })
})

describe('HITL sync / resolved', () => {
  it('memory_sync awaiting_hitl 写入 pending（含 sessionId / plan）', () => {
    const ctx = createCtx([])
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: {
          requestId: 'r1',
          status: 'awaiting_hitl',
          pendingHitl: {
            callId: 'c1',
            prompt: '创建 Plan？',
            kind: 'plan_approval',
            plan: { action: 'create', title: 'T', timeoutMs: 30_000 },
          },
          updatedAt: new Date().toISOString(),
        },
      },
      ctx,
    )
    expect(ctx.setPendingHtl).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'c1',
        sessionId: 's-current',
        kind: 'plan_approval',
        plan: expect.objectContaining({ action: 'create' }),
      }),
    )
  })

  it('memory_sync 无 awaiting_hitl 时清本会话残留弹窗', () => {
    const ctx = createCtx([])
    const clearForSession = vi.fn()
    ctx.clearPendingHitlForSession = clearForSession
    dispatchChatStreamEvent(
      {
        type: 'memory_sync',
        sessionId: 's-current',
        messages: [],
        checkpoint: null,
      },
      ctx,
    )
    expect(clearForSession).toHaveBeenCalledWith('s-current')
    expect(ctx.setPendingHtl).not.toHaveBeenCalled()
  })

  it('human_in_the_loop 透传 plan / sessionId', () => {
    const ctx = createCtx([])
    dispatchChatStreamEvent(
      {
        type: 'human_in_the_loop',
        callId: 'c2',
        prompt: '更新 TODO？',
        requestId: 'r2',
        sessionId: 's-current',
        kind: 'plan_approval',
        plan: { action: 'update_todo', timeoutMs: 30_000 },
      },
      ctx,
    )
    expect(ctx.setPendingHtl).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'c2',
        sessionId: 's-current',
        plan: expect.objectContaining({ action: 'update_todo' }),
      }),
    )
  })

  it('human_in_the_loop 透传 ask_human options', () => {
    const ctx = createCtx([])
    const options = [
      { value: 'full', label: '完整发布', description: '包含沙盒重启' },
      { value: 'restart', label: '只重启后端' },
    ]
    dispatchChatStreamEvent(
      {
        type: 'human_in_the_loop',
        callId: 'c4',
        prompt: '怎么发布？',
        requestId: 'r4',
        sessionId: 's-current',
        kind: 'prompt',
        options,
      },
      ctx,
    )
    expect(ctx.setPendingHtl).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'prompt', options }),
    )
  })

  it('human_in_the_loop 透传 present', () => {
    const ctx = createCtx([])
    dispatchChatStreamEvent(
      {
        type: 'human_in_the_loop',
        callId: 'c3',
        prompt: '选图',
        requestId: 'r3',
        sessionId: 's-current',
        kind: 'present',
        present: {
          mode: 'pick_one',
          allowSkip: false,
          layout: 'nine',
          items: [{ id: 'i1', kind: 'text', text: 'hi' }],
        },
      },
      ctx,
    )
    expect(ctx.setPendingHtl).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'present',
        present: expect.objectContaining({ mode: 'pick_one' }),
      }),
    )
  })

  it('hitl_resolved 按 callId 收起', () => {
    const ctx = createCtx([])
    const clearByCallId = vi.fn()
    ctx.clearPendingHitlByCallId = clearByCallId
    dispatchChatStreamEvent(
      { type: 'hitl_resolved', callId: 'c9', sessionId: 's-current', requestId: 'r9' },
      ctx,
    )
    expect(clearByCallId).toHaveBeenCalledWith('c9')
  })

  it('interrupted 收尾思考块；之后的 thinking 不再续计时', () => {
    const messages: ChatUiMessage[] = [
      { id: 'a1', role: 'assistant', text: '', requestId: 'r-think', streaming: true, blocks: [] },
    ]
    const ctx = createCtx(messages)
    dispatchChatStreamEvent({ type: 'thinking', text: '正在想', requestId: 'r-think' }, ctx)
    const open = messages[0]?.blocks?.find((b) => b.kind === 'thinking')
    expect(open).toMatchObject({ kind: 'thinking', status: 'streaming', text: '正在想' })

    dispatchChatStreamEvent(
      {
        type: 'interrupted',
        requestId: 'r-think',
        reason: 'user_interrupt',
        sessionId: 's-current',
      },
      ctx,
    )
    const closed = messages[0]?.blocks?.find((b) => b.kind === 'thinking')
    expect(messages[0]?.streaming).toBe(false)
    expect(closed).toMatchObject({ kind: 'thinking', status: 'done', text: '正在想' })
    if (closed?.kind === 'thinking') {
      expect(closed.finishedAt).toBeTypeOf('number')
    }

    dispatchChatStreamEvent({ type: 'thinking', text: '不该再追加', requestId: 'r-think' }, ctx)
    expect(messages[0]?.blocks?.find((b) => b.kind === 'thinking')).toMatchObject({
      text: '正在想',
      status: 'done',
    })
  })
})

describe('chat-stream-dispatch notice', () => {
  beforeEach(() => {
    resetLiveRunRegistry()
    resetLiveRunsStore()
  })

  it('把机制主动停止的说明作为 system 气泡追加到当前会话', () => {
    const messages: ChatUiMessage[] = []
    const ctx = createCtx(messages)

    dispatchChatStreamEvent(
      {
        type: 'notice',
        sessionId: 's-current',
        requestId: 'r-notice',
        message: '计划「T」仍在进行（0/6）。模型连续两轮只输出文字、没有调用工具。',
      },
      ctx,
    )

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      role: 'system',
      text: '计划「T」仍在进行（0/6）。模型连续两轮只输出文字、没有调用工具。',
      streaming: false,
      requestId: null,
    })
  })

  it('不把后台会话的提示塞进当前画布', () => {
    const messages: ChatUiMessage[] = []
    const ctx = createCtx(messages)

    dispatchChatStreamEvent(
      { type: 'notice', sessionId: 's-other', message: '后台计划已停止' },
      ctx,
    )

    expect(messages).toHaveLength(0)
  })
})
