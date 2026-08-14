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
    goalContinueRef: { current: false },
    goalContinueCountRef: { current: 0 },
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
    sendRun: vi.fn(),
    applySessionMessages: vi.fn((_list: SessionMessage[]) => undefined),
  }
}

describe('chat-stream-dispatch workflow_run discovery', () => {
  beforeEach(() => {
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
        tool: 'workflow_run',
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
        tool: 'workflow_fill_run',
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
