// scheduler 工具 + SchedulerService 单测：覆盖 schedule / cancel / list / 到点触发。
import { describe, expect, it, vi } from 'vitest'
import { SchedulerService } from '../src/business/scheduler/scheduler.service'
import { createSchedulerHandler } from '../src/business/tools/builtin/scheduler.tool'

const ctx = { requestId: 'req', signal: new AbortController().signal }

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

describe('SchedulerService 定时器', () => {
  it('schedule 一次性任务：到点触发回调并自动移除', async () => {
    const s = new SchedulerService()
    const cb = vi.fn()
    s.setTickCallback(cb)
    const job = s.schedule({
      userId: 'u1',
      sessionId: 's1',
      task: '跑一下',
      runAt: Date.now() + 80,
    })
    expect(job.id).toContain('s1')
    await wait(200)
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb.mock.calls[0]![0].job.task).toBe('跑一下')
    expect(s.list()).toHaveLength(0)
    s.onModuleDestroy()
  })

  it('interval 重复任务：到点触发后仍在列表并再次武装', async () => {
    const s = new SchedulerService()
    const cb = vi.fn()
    s.setTickCallback(cb)
    s.schedule({
      userId: 'u1',
      sessionId: 's2',
      task: '循环任务',
      runAt: Date.now() + 60,
      intervalMs: 80,
    })
    await wait(230)
    expect(cb.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(s.list()).toHaveLength(1)
    s.onModuleDestroy()
  })

  it('cancel 移除定时任务不再触发', async () => {
    const s = new SchedulerService()
    const cb = vi.fn()
    s.setTickCallback(cb)
    const job = s.schedule({
      userId: 'u1',
      sessionId: 's3',
      task: '取消我',
      runAt: Date.now() + 60,
    })
    expect(s.cancel(job.id)).toBe(true)
    await wait(150)
    expect(cb).not.toHaveBeenCalled()
    expect(s.list()).toHaveLength(0)
    s.onModuleDestroy()
  })

  it('重复 id 报错', () => {
    const s = new SchedulerService()
    s.schedule({ id: 'x', userId: 'u', sessionId: 's', task: 'a', runAt: Date.now() + 1000 })
    expect(() =>
      s.schedule({ id: 'x', userId: 'u', sessionId: 's', task: 'b', runAt: Date.now() + 1000 }),
    ).toThrow(/already exists/)
    s.onModuleDestroy()
  })
})

describe('cmd::scheduler 工具', () => {
  it('schedule：任务必填', async () => {
    const s = new SchedulerService()
    const handler = createSchedulerHandler({ scheduler: s })
    const res = await handler({ action: 'schedule', task: '' }, ctx)
    expect(res.isError).toBe(true)
    s.onModuleDestroy()
  })

  it('schedule 成功返回 job', async () => {
    const s = new SchedulerService()
    const handler = createSchedulerHandler({ scheduler: s })
    const res = await handler(
      { action: 'schedule', task: '定时汇报', delayMs: 60000 },
      { ...ctx, userId: 'u1', sessionId: 's1' },
    )
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.action).toBe('schedule')
    expect(t.task).toBe('定时汇报')
    expect(s.list()).toHaveLength(1)
    s.onModuleDestroy()
  })

  it('缺少会话上下文报错', async () => {
    const s = new SchedulerService()
    const handler = createSchedulerHandler({ scheduler: s })
    const res = await handler(
      { action: 'schedule', task: 'x', delayMs: 1000 },
      { ...ctx, userId: undefined, sessionId: undefined },
    )
    expect(res.isError).toBe(true)
    s.onModuleDestroy()
  })

  it('list 与 cancel', async () => {
    const s = new SchedulerService()
    const handler = createSchedulerHandler({ scheduler: s })
    await handler(
      { action: 'schedule', id: 'job-a', task: 'a', delayMs: 60000 },
      { ...ctx, userId: 'u1', sessionId: 's1' },
    )
    const listRes = await handler({ action: 'list' }, ctx)
    expect(JSON.parse(String(listRes.content[0]?.text)).count).toBe(1)
    const cancelRes = await handler({ action: 'cancel', id: 'job-a' }, ctx)
    expect(JSON.parse(String(cancelRes.content[0]?.text)).removed).toBe(true)
    const listRes2 = await handler({ action: 'list' }, ctx)
    expect(JSON.parse(String(listRes2.content[0]?.text)).count).toBe(0)
    s.onModuleDestroy()
  })
})
