// SessionRunService outcome 持久化 + recentOutcomes 查询单测（内存 mock PrismaService）
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionRunService } from '../src/business/session/session-run.service'

function makeRows(rows: Array<{ sessionId: string; outcome: string | null }>) {
  return {
    wawSessionRun: {
      create: vi.fn().mockResolvedValue(undefined),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue(rows),
    },
  } as unknown as import('../src/db/prisma.service').PrismaService
}

describe('SessionRunService outcome 持久化与查询', () => {
  beforeEach(() => vi.clearAllMocks())

  it('finishRun 未传 outcome 时默认落 done', async () => {
    const prisma = makeRows([])
    const svc = new SessionRunService(prisma)
    svc.finishRun({ requestId: 'r1', durationMs: 100 })
    // 异步 fire-and-forget，等待微任务
    await new Promise((r) => setTimeout(r, 0))
    expect(prisma.wawSessionRun.updateMany).toHaveBeenCalledWith({
      where: { requestId: 'r1' },
      data: expect.objectContaining({ outcome: 'done' }),
    })
  })

  it('finishRun 传 interrupted 时落 interrupted', async () => {
    const prisma = makeRows([])
    const svc = new SessionRunService(prisma)
    svc.finishRun({ requestId: 'r2', durationMs: 5, outcome: 'interrupted' })
    await new Promise((r) => setTimeout(r, 0))
    expect(prisma.wawSessionRun.updateMany).toHaveBeenCalledWith({
      where: { requestId: 'r2' },
      data: expect.objectContaining({ outcome: 'interrupted' }),
    })
  })

  it('recentOutcomes 每会话取最近一条（endedAt desc 先到先得）', async () => {
    const prisma = makeRows([
      { sessionId: 's1', outcome: 'done' },
      { sessionId: 's1', outcome: 'interrupted' },
      { sessionId: 's2', outcome: 'interrupted' },
    ])
    const svc = new SessionRunService(prisma)
    const map = await svc.recentOutcomes('u1', new Date('2026-01-01T00:00:00Z'))
    expect(map.get('s1')).toBe('done') // 最新一条
    expect(map.get('s2')).toBe('interrupted')
    expect(prisma.wawSessionRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', endedAt: { gte: expect.any(Date) }, outcome: { not: null } },
      }),
    )
  })

  it('无 prisma（单测降级）时 recentOutcomes 返回空 map', async () => {
    const svc = new SessionRunService(undefined)
    const map = await svc.recentOutcomes('u1', new Date('2026-01-01T00:00:00Z'))
    expect(map.size).toBe(0)
  })
})
