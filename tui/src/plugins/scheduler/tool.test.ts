import { describe, expect, it } from 'vitest'
import { Scheduler } from '../../agent/scheduler.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'
import { parseRunAt, schedulerHandler } from './tool.js'

function read(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0]
  if (!first || !('text' in first)) return {}
  try {
    return JSON.parse(first.text) as Record<string, unknown>
  } catch {
    return { text: first.text }
  }
}

const ctx: ToolContext = {
  requestId: 'req-1',
  signal: new AbortController().signal,
  workspaceRoot: '/tmp',
  sessionId: 's1',
}

describe('parseRunAt', () => {
  it('reads epoch milliseconds', () => {
    expect(parseRunAt('1793862600000')).toBe(1_793_862_600_000)
  })

  it('reads ISO 8601 with an offset', () => {
    expect(parseRunAt('2026-11-06T09:30:00+08:00')).toBe(Date.parse('2026-11-06T09:30:00+08:00'))
  })

  it('reads a bare wall clock as the user’s local time', () => {
    // What a person (and often the model) writes for "明天九点半". `Date.parse`
    // alone rejects the space-separated form; reading it as UTC would fire eight
    // hours off for this user.
    expect(parseRunAt('2026-11-06 09:30')).toBe(new Date(2026, 10, 6, 9, 30).getTime())
    expect(parseRunAt('2026-11-06 09:30:15')).toBe(new Date(2026, 10, 6, 9, 30, 15).getTime())
  })

  it('rejects nonsense instead of scheduling at NaN', () => {
    expect(parseRunAt('tomorrow-ish')).toBeNull()
    expect(parseRunAt('   ')).toBeNull()
  })
})

describe('cmd::scheduler handler', () => {
  it('schedules into the calling conversation, lists it, then cancels it', async () => {
    const jobs = new Scheduler()
    const handler = schedulerHandler(jobs)
    const created = read(await handler({ task: 'check the build', runAt: '2026-11-06 09:30' }, ctx))
    const job = created.job as Record<string, unknown>
    expect(job.sessionId).toBe('s1')
    expect(job.status).toBe('scheduled')

    expect(read(await handler({ action: 'list' }, ctx)).pending).toBe(1)

    const cancelled = read(await handler({ action: 'cancel', id: String(job.id) }, ctx))
    expect(cancelled.removed).toBe(true)
    const after = read(await handler({ action: 'list' }, ctx))
    expect(after.pending).toBe(0)
    expect((after.jobs as Array<{ status: string }>)[0]?.status).toBe('cancelled')
  })

  it('refuses an unparseable time and a missing task', async () => {
    const handler = schedulerHandler(new Scheduler())
    const badTime = await handler({ task: 'x', runAt: 'someday' }, ctx)
    expect(badTime.isError).toBe(true)
    const noTask = await handler({ delayMs: 1_000 }, ctx)
    expect(noTask.isError).toBe(true)
  })
})
