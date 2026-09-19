// ConversationMemory：LLM/UI 消息落盘 + checkpoint 断点续联。
import { describe, expect, it } from 'vitest'
import { InMemoryConversationMemory, llmMessagesToUi } from '../src/business/conversation-memory'

describe('InMemoryConversationMemory', () => {
  it('setLlmMessages 丢掉已完成回合的 image_url', () => {
    const mem = new InMemoryConversationMemory()
    mem.setLlmMessages('s1', 'u1', [
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
        ],
      },
      { role: 'assistant', content: '好了' },
    ])
    const stored = mem.getLlmMessages('s1', 'u1')
    expect(JSON.stringify(stored)).not.toContain('image_url')
    expect(stored).toEqual([
      { role: 'user', content: '看图' },
      { role: 'assistant', content: '好了' },
    ])
  })

  it('按用户隔离 LLM / UI 消息', () => {
    const mem = new InMemoryConversationMemory()
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'hi' }])
    mem.appendUiMessage('s1', 'u1', { role: 'user', text: 'hi' })
    expect(mem.getLlmMessages('s1', 'u2')).toEqual([])
    expect(mem.getUiMessages('s1', 'u1')).toHaveLength(1)
    expect(mem.getUiMessages('s1', 'u2')).toHaveLength(0)
  })

  it('checkpoint 保存与 toSummary', () => {
    const mem = new InMemoryConversationMemory()
    mem.saveCheckpoint({
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      status: 'interrupted',
      messages: [{ role: 'user', content: 'a' }],
      partialAssistantText: 'hel',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const cp = mem.getCheckpoint('s1', 'u1')
    expect(cp?.partialAssistantText).toBe('hel')
    expect(mem.toSummary(cp!)).toMatchObject({ requestId: 'r1', status: 'interrupted' })
    mem.clearCheckpoint('s1', 'u1')
    expect(mem.getCheckpoint('s1', 'u1')).toBeUndefined()
  })

  it('awaiting_hitl summary 带 pendingHitl', () => {
    const mem = new InMemoryConversationMemory()
    mem.saveCheckpoint({
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      status: 'awaiting_hitl',
      messages: [],
      pendingHitl: { callId: 'c1', prompt: '确认?' },
      updatedAt: new Date().toISOString(),
    })
    expect(mem.toSummary(mem.getCheckpoint('s1', 'u1')!)).toEqual({
      requestId: 'r1',
      status: 'awaiting_hitl',
      pendingHitl: { callId: 'c1', prompt: '确认?' },
      updatedAt: expect.any(String),
    })
  })

  it('completed checkpoint 不进 summary', () => {
    const mem = new InMemoryConversationMemory()
    const cp = {
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      status: 'completed' as const,
      messages: [],
      updatedAt: new Date().toISOString(),
    }
    expect(mem.toSummary(cp)).toBeNull()
  })

  it('running checkpoint（HITL 已解除）不进 summary', () => {
    const mem = new InMemoryConversationMemory()
    const cp = {
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      status: 'running' as const,
      messages: [],
      updatedAt: new Date().toISOString(),
    }
    expect(mem.toSummary(cp)).toBeNull()
  })

  it('appendUiMessage 保留 blocks 字段', () => {
    const mem = new InMemoryConversationMemory()
    mem.appendUiMessage('s1', 'u1', {
      role: 'assistant',
      text: 'hi',
      blocks: [
        { kind: 'text', text: 'hi' },
        {
          kind: 'tool',
          run: {
            callId: 'c1',
            tool: 'misc::echo',
            args: {},
            status: 'success',
            startedAt: 1,
          },
        },
      ],
    })
    const ui = mem.getUiMessages('s1', 'u1')
    expect(ui[0]?.blocks).toHaveLength(2)
  })

  it('upsertInProgressAssistant 按 requestId 覆盖半截助手，remove 后消失', () => {
    const mem = new InMemoryConversationMemory()
    mem.appendUiMessage('s1', 'u1', { role: 'user', text: '问' })
    mem.upsertInProgressAssistant('s1', 'u1', {
      requestId: 'r1',
      text: '半',
      blocks: [{ kind: 'text', text: '半' }],
    })
    mem.upsertInProgressAssistant('s1', 'u1', {
      requestId: 'r1',
      text: '半截',
      blocks: [{ kind: 'text', text: '半截' }],
    })
    const ui = mem.getUiMessages('s1', 'u1')
    expect(ui).toHaveLength(2)
    expect(ui[1]).toMatchObject({ id: 'in-progress:r1', text: '半截' })
    mem.removeInProgressAssistant('s1', 'u1', 'r1')
    expect(mem.getUiMessages('s1', 'u1').map((m) => m.id)).toEqual([ui[0]!.id])
  })
})

describe('llmMessagesToUi', () => {
  it('投影 user/assistant，跳过 tool', () => {
    const ui = llmMessagesToUi([
      { role: 'user', content: '问' },
      {
        role: 'assistant',
        content: '答',
        tool_calls: [
          { id: '1', type: 'function', function: { name: 'misc::echo', arguments: '{"t":1}' } },
        ],
      },
      { role: 'tool', tool_call_id: '1', content: '1' },
    ])
    expect(ui.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(ui[1]?.text).toContain('🔧 misc::echo')
  })
})
