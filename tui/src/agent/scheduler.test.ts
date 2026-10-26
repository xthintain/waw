import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Scheduler } from './scheduler.js'

const START = 1_700_000_000_000

describe('Scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fires a one-shot job at runAt and records the firing', () => {
    const fired: Array<{ task: string; id: string; at: number }> = []
    const s = new Scheduler()
    s.setDispatcher((task, job) => fired.push({ task, id: job.id, at: job.firedAt ?? 0 }))
    const job = s.schedule({ id: 'j1', task: 'check build', delayMs: 5_000 })
    expect(job.runAt).toBe(START + 5_000)
    expect(job.status).toBe('scheduled')

    vi.advanceTimersByTime(4_999)
    expect(fired).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(fired).toEqual([{ task: 'check build', id: 'j1', at: START + 5_000 }])
    expect(s.list()[0]?.status).toBe('fired')
  })

  it('accepts an absolute epoch runAt', () => {
    const s = new Scheduler()
    const seen = vi.fn()
    s.setDispatcher(seen)
    s.schedule({ task: 'absolute', runAt: START + 1_000 })
    vi.advanceTimersByTime(1_000)
    expect(seen).toHaveBeenCalledOnce()
  })

  it('cancels a pending job so it never fires', () => {
    const s = new Scheduler()
    const seen = vi.fn()
    s.setDispatcher(seen)
    s.schedule({ id: 'j', task: 'nope', delayMs: 1_000 })
    expect(s.cancel('j')).toBe(true)
    expect(s.cancel('j')).toBe(false)
    vi.advanceTimersByTime(5_000)
    expect(seen).not.toHaveBeenCalled()
    expect(s.list()).toHaveLength(0)
  })

  it('reschedules an interval job after each firing', () => {
    const s = new Scheduler()
    const seen = vi.fn()
    s.setDispatcher(seen)
    s.schedule({ id: 'repeat', task: 'tick', delayMs: 1_000, intervalMs: 2_000 })

    vi.advanceTimersByTime(1_000)
    expect(seen).toHaveBeenCalledTimes(1)

    // Its next runAt moved forward and it is scheduled again, not lost.
    const [job] = s.list()
    expect(job?.status).toBe('scheduled')
    expect(job?.runAt).toBe(START + 3_000)

    vi.advanceTimersByTime(2_000)
    expect(seen).toHaveBeenCalledTimes(2)
    expect(s.list()[0]?.runAt).toBe(START + 5_000)
  })

  it('replaces a job when the same id is scheduled again', () => {
    const s = new Scheduler()
    const seen = vi.fn()
    s.setDispatcher(seen)
    s.schedule({ id: 'same', task: 'old', delayMs: 1_000 })
    s.schedule({ id: 'same', task: 'new', delayMs: 3_000 })
    expect(s.list()).toHaveLength(1)

    vi.advanceTimersByTime(1_000)
    expect(seen).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(seen).toHaveBeenCalledOnce()
    expect(seen.mock.calls[0]?.[0]).toBe('new')
  })

  it('records an error when no dispatcher is attached', () => {
    const s = new Scheduler()
    s.schedule({ id: 'orphan', task: 'x', delayMs: 10 })
    vi.advanceTimersByTime(10)
    const [job] = s.list()
    expect(job?.status).toBe('fired')
    expect(job?.lastError).toContain('no dispatcher')
  })

  it('survives a throwing dispatcher and reports it', () => {
    const s = new Scheduler()
    s.setDispatcher(() => {
      throw new Error('feed is gone')
    })
    s.schedule({ id: 'boom', task: 'x', delayMs: 10 })
    vi.advanceTimersByTime(10)
    expect(s.list()[0]?.status).toBe('fired')
    expect(s.list()[0]?.lastError).toBe('feed is gone')
  })

  it('validates input', () => {
    const s = new Scheduler()
    expect(() => s.schedule({ task: 'x' })).toThrow('runAt/delayMs required')
    expect(() => s.schedule({ task: '  ', delayMs: 1 })).toThrow('task required')
    expect(() => s.schedule({ task: 'x', delayMs: 1, intervalMs: 0 })).toThrow(
      'intervalMs must be > 0',
    )
  })

  it('lists pending jobs ordered by runAt', () => {
    const s = new Scheduler()
    s.schedule({ id: 'late', task: 'b', delayMs: 9_000 })
    s.schedule({ id: 'early', task: 'a', delayMs: 1_000 })
    expect(s.list().map((j) => j.id)).toEqual(['early', 'late'])
  })

  it('dispose clears pending timers', () => {
    const s = new Scheduler()
    const seen = vi.fn()
    s.setDispatcher(seen)
    s.schedule({ task: 'x', delayMs: 1_000 })
    s.dispose()
    vi.advanceTimersByTime(5_000)
    expect(seen).not.toHaveBeenCalled()
  })
})
