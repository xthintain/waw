import { describe, expect, it, vi } from 'vitest'
import type { ConversationMemory } from '../src/business/conversation-memory'
import type { SessionRunService } from '../src/business/session/session-run.service'
import {
  applyRunStreamEvent,
  type RunStreamDeps,
} from '../src/business/agent-gateway/stream-effects'

describe('run-stream-effects', () => {
  it('done 会关闭仅有的 streaming thinking、删除草稿并落最终消息', () => {
    const removeInProgressAssistant = vi.fn()
    const appendUiMessage = vi.fn()
    const setLlmMessages = vi.fn()
    const clearCheckpoint = vi.fn()
    const finishRun = vi.fn()
    const state = {
      assistantUi: '',
      uiBlocks: [],
      completed: false,
    }
    const run = {
      messages: [],
      reason: 'client_abort' as const,
      liveDraft: true,
    }
    const deps: RunStreamDeps = {
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      startedAt: Date.now(),
      run,
      memory: {
        removeInProgressAssistant,
        appendUiMessage,
        setLlmMessages,
        clearCheckpoint,
      } as unknown as ConversationMemory,
      runs: { finishRun } as unknown as SessionRunService,
      persistInterruptedCheckpoint: vi.fn(),
      saveFailedCheckpoint: vi.fn(),
    }

    applyRunStreamEvent({ type: 'thinking', text: '思考完成', requestId: 'r1' }, state, deps)
    expect(state.uiBlocks[0]).toMatchObject({ kind: 'thinking', status: 'streaming' })

    const outcome = applyRunStreamEvent({ type: 'done', requestId: 'r1' }, state, deps)

    expect(outcome).toMatchObject({ action: 'forward', event: { type: 'done' } })
    expect(state.completed).toBe(true)
    expect(run.liveDraft).toBe(false)
    expect(removeInProgressAssistant).toHaveBeenCalledWith('s1', 'u1', 'r1')
    expect(appendUiMessage).toHaveBeenCalledWith(
      's1',
      'u1',
      expect.objectContaining({
        role: 'assistant',
        blocks: [expect.objectContaining({ kind: 'thinking', status: 'done' })],
      }),
    )
    expect(finishRun).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r1', outcome: 'done' }),
    )
  })

  it('retract 撤掉草稿里失败那次请求的正文与思考', () => {
    const state = { assistantUi: '', uiBlocks: [], completed: false }
    const deps = {
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      startedAt: Date.now(),
      run: { messages: [], reason: 'client_abort' as const, liveDraft: true },
      memory: {} as unknown as ConversationMemory,
      runs: {} as unknown as SessionRunService,
      persistInterruptedCheckpoint: vi.fn(),
      saveFailedCheckpoint: vi.fn(),
    } satisfies RunStreamDeps

    applyRunStreamEvent({ type: 'token', text: '半截答案', requestId: 'r1' }, state, deps)
    applyRunStreamEvent({ type: 'thinking', text: '想法', requestId: 'r1' }, state, deps)
    const outcome = applyRunStreamEvent(
      { type: 'retract', requestId: 'r1', dropTextChars: 2, dropThinkingChars: 1 },
      state,
      deps,
    )

    expect(outcome).toMatchObject({ action: 'forward', event: { type: 'retract' } })
    expect(state.assistantUi).toBe('半截')
    const text = state.uiBlocks
      .filter((b) => b.kind === 'text')
      .map((b) => (b.kind === 'text' ? b.text : ''))
      .join('')
    expect(text).toBe('半截')
    const thinking = state.uiBlocks
      .filter((b) => b.kind === 'thinking')
      .map((b) => (b.kind === 'thinking' ? b.text : ''))
      .join('')
    expect(thinking).toBe('想')
  })
})
