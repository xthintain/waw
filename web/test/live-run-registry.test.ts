import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dispatch, SetStateAction } from 'react'
import {
  dispatchChatStreamEvent,
  type ChatStreamCtx,
  type ChatUiMessage,
} from '../src/lib/chat-stream-dispatch'
import {
  bindRequestToSession,
  dropSessionSnapshot,
  peekSessionSnapshot,
  resetLiveRunRegistry,
  stashSessionSnapshot,
  takeSessionSnapshot,
} from '../src/lib/live-run-registry'

function createCtx(messages: ChatUiMessage[], sessionId = 's-visible'): ChatStreamCtx {
  const setMessages: Dispatch<SetStateAction<ChatUiMessage[]>> = (next) => {
    if (typeof next === 'function') {
      messages.splice(0, messages.length, ...next(messages))
      return
    }
    messages.splice(0, messages.length, ...next)
  }
  return {
    sessionIdRef: { current: sessionId },
    runStartedAt: { current: null },
    llm: { selected: null, applySessionMeta: vi.fn() },
    setActiveSessionId: vi.fn(),
    bumpSessionList: vi.fn(),
    setMessages,
    setSessionLoading: vi.fn(),
    setCheckpoint: vi.fn(),
    setRunStatus: vi.fn(),
    setBusy: vi.fn(),
    setActiveRequestId: vi.fn(),
    setPendingHtl: vi.fn(),
    applySessionMessages: vi.fn(),
  }
}

describe('live-run-registry + 后台流', () => {
  beforeEach(() => {
    resetLiveRunRegistry()
  })

  it('切走会话后 token 写入缓存，不影响当前画布', () => {
    const visible: ChatUiMessage[] = [
      { id: 'v1', role: 'assistant', text: 'other', requestId: 'r-other', streaming: true },
    ]
    const bg: ChatUiMessage[] = [
      { id: 'a1', role: 'assistant', text: 'hi', requestId: 'r-bg', streaming: true },
    ]
    stashSessionSnapshot('s-bg', bg, { requestId: 'r-bg', busy: true })
    bindRequestToSession('r-bg', 's-bg')

    const ctx = createCtx(visible, 's-visible')
    dispatchChatStreamEvent({ type: 'token', text: ' world', requestId: 'r-bg' }, ctx)

    expect(visible[0]!.text).toBe('other')
    const cached = takeSessionSnapshot('s-bg')
    expect(cached?.messages[0]?.text).toContain('world')
    expect(ctx.setBusy).not.toHaveBeenCalled()
  })

  it('后台 done 不清理当前会话 busy', () => {
    const visible: ChatUiMessage[] = [
      { id: 'v1', role: 'assistant', text: 'x', requestId: 'r-vis', streaming: true },
    ]
    stashSessionSnapshot(
      's-bg',
      [{ id: 'a1', role: 'assistant', text: 'done?', requestId: 'r-bg', streaming: true }],
      { requestId: 'r-bg', busy: true },
    )
    bindRequestToSession('r-bg', 's-bg')
    const ctx = createCtx(visible, 's-visible')
    dispatchChatStreamEvent({ type: 'done', requestId: 'r-bg' }, ctx)
    expect(ctx.setBusy).not.toHaveBeenCalled()
    expect(ctx.bumpSessionList).toHaveBeenCalled()
    const cached = takeSessionSnapshot('s-bg')
    expect(cached?.busy).toBe(false)
    expect(cached?.messages.every((m) => !m.streaming)).toBe(true)
  })

  it('dropSessionSnapshot 后 hasLive 不应再被陈旧缓存挡住', () => {
    stashSessionSnapshot(
      's1',
      [{ id: 'a1', role: 'assistant', text: 'x', requestId: 'r1', streaming: true }],
      { requestId: 'r1', busy: false },
    )
    dropSessionSnapshot('s1')
    expect(peekSessionSnapshot('s1')).toBeNull()
  })

  it('session 工具在用户已切走时不抢焦点', () => {
    const visible: ChatUiMessage[] = []
    const ctx = createCtx(visible, 's-other')
    dispatchChatStreamEvent(
      {
        type: 'tool_call',
        tool: 'session',
        args: { sessionId: 's-newrun' },
        callId: 'c1',
        requestId: 'r1',
      },
      ctx,
    )
    expect(ctx.setActiveSessionId).not.toHaveBeenCalled()
    expect(ctx.sessionIdRef.current).toBe('s-other')
  })
})
