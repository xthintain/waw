// PrismaConversationMemory idle 卸载：30 分钟内未使用的会话从 L1 卸载，再次使用重新加载。
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { PrismaConversationMemory } from '../src/business/session/prisma-conversation-memory'

function mockPrisma() {
  return {
    wawSessionMemory: {
      upsert: vi.fn(async () => ({})),
      findFirst: vi.fn(async () => null),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    wawSession: {
      findFirst: vi.fn(async () => ({ userId: 'u1' })),
    },
  }
}

function mockRedis() {
  const store = new Map<string, string>()
  return {
    store,
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value)
      return 'OK'
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    del: vi.fn(async (key: string) => {
      store.delete(key)
      return 1
    }),
  }
}

function ui(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: 'user' as const,
    text: `t${i}`,
    createdAt: new Date().toISOString(),
  }))
}

describe('PrismaConversationMemory idle 卸载', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('会话写入后驻留 L1，空闲超过 TTL 后 sweepIdle 卸载', () => {
    const prisma = mockPrisma()
    const mem = new PrismaConversationMemory(prisma as never, null, 300, 0, 30 * 60 * 1000)
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'hi' }])
    mem.setUiMessages('s1', 'u1', ui(2))
    expect(mem.size()).toBe(1)
    expect(mem.isLoaded('s1', 'u1')).toBe(true)

    // 还没到 30 分钟：不卸载
    vi.advanceTimersByTime(29 * 60 * 1000)
    mem.sweepIdle(30 * 60 * 1000)
    expect(mem.size()).toBe(1)

    // 超过 30 分钟：卸载
    vi.advanceTimersByTime(2 * 60 * 1000)
    const evicted = mem.sweepIdle(30 * 60 * 1000)
    expect(evicted).toContain('u1:s1')
    expect(mem.size()).toBe(0)
    expect(mem.isLoaded('s1', 'u1')).toBe(false)
  })

  it('每次 touch/写刷新 lastAccess，活跃会话不被卸载', () => {
    const prisma = mockPrisma()
    const mem = new PrismaConversationMemory(prisma as never, null, 300, 0, 30 * 60 * 1000)
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'a' }])
    // 间隔写入使 lastAccess 始终新鲜
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(10 * 60 * 1000)
      mem.appendUiMessage('s1', 'u1', { role: 'user', text: `t${i}` })
    }
    // 每次写入间隔 10min < 30min，始终驻留
    expect(mem.size()).toBe(1)
    mem.sweepIdle(30 * 60 * 1000)
    expect(mem.size()).toBe(1)
  })

  it('activeKeys 内的会话即使超时也不卸载', () => {
    const prisma = mockPrisma()
    const mem = new PrismaConversationMemory(prisma as never, null, 300, 0, 30 * 60 * 1000)
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'a' }])
    mem.setLlmMessages('s2', 'u1', [{ role: 'user', content: 'b' }])
    vi.advanceTimersByTime(40 * 60 * 1000)
    const evicted = mem.sweepIdle(30 * 60 * 1000, new Set(['u1:s1']))
    expect(evicted).toEqual(['u1:s2'])
    expect(mem.size()).toBe(1)
  })

  it('hydrate 重新加载已卸载会话（数据来自 Redis/PG）', async () => {
    const prisma = mockPrisma()
    const redis = mockRedis()
    // 持久化层保留快照
    prisma.wawSessionMemory.findFirst.mockResolvedValue({
      sessionId: 's1',
      userId: 'u1',
      llmMessages: [{ role: 'user', content: 'old' }],
      uiMessages: ui(3),
      checkpoint: null,
    })
    const mem = new PrismaConversationMemory(
      prisma as never,
      redis as never,
      300,
      0,
      30 * 60 * 1000,
    )
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'a' }])
    expect(mem.isLoaded('s1', 'u1')).toBe(true)

    // 空闲超时卸载
    vi.advanceTimersByTime(40 * 60 * 1000)
    mem.sweepIdle(30 * 60 * 1000)
    expect(mem.size()).toBe(0)

    // 再次使用：hydrate 从持久化恢复
    await mem.hydrate('s1', 'u1')
    expect(mem.getUiMessages('s1', 'u1')).toHaveLength(3)
    expect(mem.getLlmMessages('s1', 'u1')).toHaveLength(1)
  })
})
