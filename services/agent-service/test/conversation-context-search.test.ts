import { describe, expect, it } from 'vitest'
import { InMemoryConversationMemory } from '../src/business/conversation-memory'
import { ConversationContextSearchService } from '../src/business/session/conversation-context-search.service'
import { InMemorySessionStore } from '../src/business/session-store'
import { createSearchConversationContextHandler } from '../src/business/tools/builtin/search-conversation-context.tool'

describe('ConversationContextSearchService', () => {
  it('跨会话关键词检索 UI 消息', async () => {
    const sessions = new InMemorySessionStore()
    const memory = new InMemoryConversationMemory()
    const userId = 'u1'
    const s1 = await sessions.create(userId, '内核调试')
    const s2 = await sessions.create(userId, '闲聊')
    memory.appendUiMessage(s1.id, userId, { role: 'user', text: 'ffs_ready EINVAL 怎么查' })
    memory.appendUiMessage(s1.id, userId, {
      role: 'assistant',
      text: '建议用 ftrace 追踪 ffs_ready',
    })
    memory.appendUiMessage(s2.id, userId, { role: 'user', text: '今天天气不错' })

    const search = new ConversationContextSearchService(sessions, memory)
    const result = await search.search({
      userId,
      query: 'ffs_ready',
      matchMode: 'any',
    })

    expect(result.dataSource).toBe('memory')
    expect(result.sessionsScanned).toBeGreaterThanOrEqual(2)
    expect(result.count).toBeGreaterThanOrEqual(2)
    expect(result.hits.every((h) => h.sessionId === s1.id)).toBe(true)
    expect(result.hits[0]?.excerpt.toLowerCase()).toContain('ffs_ready')
  })

  it('exclude 排除主观不想要的内容', async () => {
    const sessions = new InMemorySessionStore()
    const memory = new InMemoryConversationMemory()
    const userId = 'u1'
    const s = await sessions.create(userId, '混合')
    memory.appendUiMessage(s.id, userId, { role: 'user', text: 'kernel ffs bug' })
    memory.appendUiMessage(s.id, userId, { role: 'user', text: 'kernel network bug' })

    const search = new ConversationContextSearchService(sessions, memory)
    const result = await search.search({
      userId,
      query: 'kernel bug',
      exclude: 'network',
      sessionId: s.id,
    })

    expect(result.count).toBe(1)
    expect(result.hits[0]?.excerpt).toContain('ffs')
  })

  it('scope=current 只查当前会话', async () => {
    const sessions = new InMemorySessionStore()
    const memory = new InMemoryConversationMemory()
    const userId = 'u1'
    const a = await sessions.create(userId, 'A')
    const b = await sessions.create(userId, 'B')
    memory.appendUiMessage(a.id, userId, { role: 'user', text: 'secret-alpha' })
    memory.appendUiMessage(b.id, userId, { role: 'user', text: 'secret-beta' })

    const search = new ConversationContextSearchService(sessions, memory)
    const result = await search.search({
      userId,
      query: 'secret',
      scope: 'current',
      currentSessionId: b.id,
    })

    expect(result.sessionsScanned).toBe(1)
    expect(result.hits.every((h) => h.sessionId === b.id)).toBe(true)
  })
})

describe('search_conversation_context tool', () => {
  it('返回 JSON 检索结果', async () => {
    const sessions = new InMemorySessionStore()
    const memory = new InMemoryConversationMemory()
    const userId = 'u1'
    const s = await sessions.create(userId, 't')
    memory.appendUiMessage(s.id, userId, { role: 'user', text: 'hello context search' })

    const search = new ConversationContextSearchService(sessions, memory)
    const handler = createSearchConversationContextHandler(search)
    const result = await handler(
      { query: 'context', filterNotes: '只看用户消息' },
      {
        requestId: 'r1',
        signal: new AbortController().signal,
        userId,
        sessionId: s.id,
      },
    )

    expect(result.isError).toBeFalsy()
    const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : ''
    const parsed = JSON.parse(text) as { filterNotes?: string; count: number }
    expect(parsed.filterNotes).toBe('只看用户消息')
    expect(parsed.count).toBeGreaterThanOrEqual(1)
  })
})
