/**
 * `/schedules/*` — the 任务 panel's write side of scheduled tasks.
 *
 * The panel posts a wall-clock (epoch ms) and the conversation to wake; the host
 * answers with the job it actually registered. These cases pin the contract the
 * panel renders: a job belongs to the session that asked, a list is filtered by
 * conversation, and a cancel leaves the row visible as history rather than
 * pretending it never existed.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Scheduler } from '../src/agent/scheduler.js'
import { sendJson } from '../src/host/http-io.js'
import { handleSchedulerRoutes } from '../src/host/scheduler-routes.js'

const servers: Server[] = []
const clocks: Scheduler[] = []

async function harness(options: { disabled?: boolean } = {}): Promise<string> {
  const scheduler = new Scheduler()
  clocks.push(scheduler)
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (
        await handleSchedulerRoutes(req, res, url, {
          api: () => (options.disabled ? undefined : scheduler),
          loopback: true,
        })
      ) {
        return
      }
      sendJson(res, 404, { ok: false, message: 'not found' })
    })().catch((err: unknown) => {
      sendJson(res, 500, { message: err instanceof Error ? err.message : String(err) })
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return `http://127.0.0.1:${port}`
}

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

afterEach(async () => {
  for (const scheduler of clocks.splice(0)) scheduler.dispose()
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('scheduled task routes', () => {
  it('registers a job for the conversation that asked and lists it there', async () => {
    const base = await harness()
    const runAt = Date.now() + 3_600_000
    const created = await post(base, '/schedules', {
      task: 'check the build',
      runAt,
      sessionId: 'conv-a',
    }).then((res) => res.json())
    expect(created.ok).toBe(true)
    expect(created.job.sessionId).toBe('conv-a')
    expect(created.job.runAt).toBe(runAt)
    expect(created.job.status).toBe('scheduled')

    const mine = await fetch(`${base}/schedules?sessionId=conv-a`).then((res) => res.json())
    expect(mine.pending).toBe(1)
    const other = await fetch(`${base}/schedules?sessionId=conv-b`).then((res) => res.json())
    expect(other.jobs).toHaveLength(0)
  })

  it('cancels a pending job and reports it as history, not as pending', async () => {
    const base = await harness()
    const created = await post(base, '/schedules', {
      task: 'x',
      delayMs: 60_000,
      sessionId: 'conv-a',
    }).then((res) => res.json())
    const cancelled = await post(base, '/schedules/cancel', { id: created.job.id }).then((res) =>
      res.json(),
    )
    expect(cancelled.removed).toBe(true)
    expect(cancelled.job.status).toBe('cancelled')

    const listed = await fetch(`${base}/schedules`).then((res) => res.json())
    expect(listed.pending).toBe(0)
    expect(listed.jobs[0].status).toBe('cancelled')
  })

  it('answers 503 when the scheduler module is off', async () => {
    const base = await harness({ disabled: true })
    const res = await fetch(`${base}/schedules`)
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.message).toContain('scheduler module is disabled')
  })

  it('refuses a body with no task or no time', async () => {
    const base = await harness()
    expect((await post(base, '/schedules', { runAt: Date.now() + 1_000 })).status).toBe(400)
    expect((await post(base, '/schedules', { task: 'x' })).status).toBe(400)
  })
})
