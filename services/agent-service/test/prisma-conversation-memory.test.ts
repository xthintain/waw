// PrismaConversationMemory：防抖刷 PG + Redis L2 降级 + hydrate 防短缓存覆盖。
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import {
  PrismaConversationMemory,
  pickRicherSnapshot,
  snapshotRichness,
} from '../src/business/session/prisma-conversation-memory'

function mockPrisma() {
  return {
    wawSessionMemory: {
      upsert: vi.fn(async () => ({})),
      findFirst: vi.fn(async () => null),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    // flushPgNow 会先查 session owner 确认写入归属；owner 存在才继续 upsert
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

describe('snapshotRichness / pickRicherSnapshot', () => {
  it('优先选择 UI 消息更多的快照', () => {
    const short = {
      llmMessages: [{ role: 'user' as const, content: 'x' }],
      uiMessages: ui(1),
      checkpoint: null,
    }
    const long = { llmMessages: [], uiMessages: ui(3), checkpoint: null }
    expect(snapshotRichness(long)).toBeGreaterThan(snapshotRichness(short))
    expect(pickRicherSnapshot(short, long)).toBe(long)
  })
})

describe('PrismaConversationMemory debounce + redis', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('多次 setLlmMessages 在防抖窗口内只 upsert 一次', async () => {
    const prisma = mockPrisma()
    const mem = new PrismaConversationMemory(prisma as never, null, 300)
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'a' }])
    mem.setLlmMessages('s1', 'u1', [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
    ])
    mem.setLlmMessages('s1', 'u1', [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ])
    expect(prisma.wawSessionMemory.upsert).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(prisma.wawSessionMemory.upsert).toHaveBeenCalledTimes(1)
    const arg = prisma.wawSessionMemory.upsert.mock.calls[0]![0] as {
      update: { llmMessages: unknown[] }
    }
    expect(arg.update.llmMessages).toHaveLength(3)
  })

  it('saveCheckpoint 立即 flush（不等防抖）', async () => {
    const prisma = mockPrisma()
    const mem = new PrismaConversationMemory(prisma as never, null, 300)
    mem.saveCheckpoint({
      requestId: 'r1',
      sessionId: 's1',
      userId: 'u1',
      status: 'interrupted',
      messages: [{ role: 'user', content: 'x' }],
      updatedAt: new Date().toISOString(),
    })
    await Promise.resolve()
    expect(prisma.wawSessionMemory.upsert).toHaveBeenCalledTimes(1)
  })

  it('run checkpoint 与 goal/plan 同列落盘，hydrate 能还原 goal', async () => {
    const { encodeCheckpointForPg, decodeCheckpointFromPg } =
      await import('../src/business/session/prisma-conversation-memory')
    const encoded = encodeCheckpointForPg(
      {
        requestId: 'r1',
        sessionId: 's1',
        userId: 'u1',
        status: 'failed',
        messages: [{ role: 'user', content: 'x' }],
        updatedAt: 't',
      },
      {
        objective: '收口商城',
        status: 'active',
        startedAt: 't',
        updatedAt: 't',
        tokensUsed: 1,
        timeUsedSeconds: 2,
        iterationCount: 3,
      },
      null,
    )
    expect(encoded).toMatchObject({
      requestId: 'r1',
      status: 'failed',
      _wawGoalStore: { status: 'active', objective: '收口商城' },
    })
    const decoded = decodeCheckpointFromPg(encoded as never)
    expect(decoded.checkpoint).toMatchObject({ requestId: 'r1', status: 'failed' })
    expect(decoded.checkpoint).not.toHaveProperty('_wawGoalStore')
    expect(decoded.goal).toMatchObject({ status: 'active', objective: '收口商城' })
    expect(decoded.plan).toBeNull()
  })

  it('工程树导入等待 PG 落盘并向调用方传播失败', async () => {
    const prisma = mockPrisma()
    let release!: () => void
    prisma.wawSessionMemory.upsert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({})
        }),
    )
    const mem = new PrismaConversationMemory(prisma as never, null, 300)
    let settled = false
    const imported = mem
      .importMemorySnapshot('s1', 'u1', {
        llmMessages: [{ role: 'user', content: 'restored' }],
        uiMessages: ui(1),
        checkpoint: null,
      })
      .then(() => {
        settled = true
      })
    await vi.waitFor(() => {
      expect(prisma.wawSessionMemory.upsert).toHaveBeenCalledTimes(1)
    })
    expect(settled).toBe(false)
    release()
    await imported
    expect(settled).toBe(true)

    prisma.wawSessionMemory.upsert.mockRejectedValueOnce(new Error('pg unavailable'))
    await expect(
      mem.importMemorySnapshot('s1', 'u1', { llmMessages: [], uiMessages: [], checkpoint: null }),
    ).rejects.toThrow('pg unavailable')
  })

  it('写 Redis；Redis 失败后降级仍可刷 PG', async () => {
    const prisma = mockPrisma()
    const redis = mockRedis()
    redis.set.mockRejectedValueOnce(new Error('down'))
    const mem = new PrismaConversationMemory(prisma as never, redis as never, 50)
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'hi' }])
    await vi.waitFor(() => {
      expect(redis.set).toHaveBeenCalled()
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(prisma.wawSessionMemory.upsert).toHaveBeenCalled()
    redis.set.mockClear()
    mem.setLlmMessages('s1', 'u1', [{ role: 'user', content: 'hi2' }])
    await Promise.resolve()
    await Promise.resolve()
    expect(redis.set).not.toHaveBeenCalled()
  })

  it('hydrate 在 Redis 更短时采用 PG', async () => {
    const prisma = mockPrisma()
    const redis = mockRedis()
    await redis.set(
      'waw:mem:u1:s1',
      JSON.stringify({
        llmMessages: [{ role: 'user', content: 'old' }],
        uiMessages: ui(1),
        checkpoint: null,
      }),
    )
    prisma.wawSessionMemory.findFirst.mockResolvedValue({
      sessionId: 's1',
      userId: 'u1',
      llmMessages: [
        { role: 'user', content: 'old' },
        { role: 'assistant', content: 'new' },
      ],
      uiMessages: ui(3),
      checkpoint: null,
    })
    const mem = new PrismaConversationMemory(prisma as never, redis as never, 300)
    await mem.hydrate('s1', 'u1')
    expect(mem.getUiMessages('s1', 'u1')).toHaveLength(3)
    expect(prisma.wawSessionMemory.findFirst).toHaveBeenCalled()
  })

  it('hydrate 不让更短的 Redis 覆盖本进程更完整的 L1', async () => {
    const prisma = mockPrisma()
    const redis = mockRedis()
    const mem = new PrismaConversationMemory(prisma as never, redis as never, 300)
    mem.setUiMessages('s1', 'u1', ui(4))
    await redis.set(
      'waw:mem:u1:s1',
      JSON.stringify({
        llmMessages: [],
        uiMessages: ui(1),
        checkpoint: null,
      }),
    )
    await mem.hydrate('s1', 'u1')
    expect(mem.getUiMessages('s1', 'u1')).toHaveLength(4)
  })

  it('并发 append 后 Redis 最终为最新完整快照（无乱序覆盖）', async () => {
    vi.useRealTimers()
    const prisma = mockPrisma()
    const redis = mockRedis()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    let setCount = 0
    redis.set.mockImplementation(async (key: string, value: string) => {
      setCount += 1
      if (setCount === 1) await firstGate
      redis.store.set(key, value)
      return 'OK'
    })
    const mem = new PrismaConversationMemory(prisma as never, redis as never, 300)
    mem.appendUiMessage('s1', 'u1', { role: 'user', text: 'a' })
    mem.appendUiMessage('s1', 'u1', {
      role: 'assistant',
      text: 'b',
      blocks: [{ kind: 'text', text: 'b' }],
    })
    releaseFirst()
    await vi.waitFor(() => {
      const raw = redis.store.get('waw:mem:u1:s1')
      expect(raw).toBeTruthy()
      const parsed = JSON.parse(raw!) as { uiMessages: unknown[] }
      expect(parsed.uiMessages).toHaveLength(2)
    })
  })
})
