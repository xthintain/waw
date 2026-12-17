/**
 * `/tasks/*` host routes: the panel's read side and the kill switch.
 *
 * Covers the loopback gate, module-disabled 503, listing/output budgets, body
 * validation, and the three kill-switch outcomes (killed / unknown 404 /
 * already settled 409).
 */
import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskOutput, TaskRegistry, TaskSummary } from '../agent/task-registry.js'
import { handleTaskRoutes, type TaskRouteDeps } from './task-routes.js'
import { sendJson } from './http-io.js'

const servers: Array<{ close: () => Promise<void> }> = []

function task(id: string, status: TaskSummary['status'] = 'running'): TaskSummary {
  return {
    id,
    kind: 'shell',
    sessionId: 's1',
    command: `echo ${id}`,
    cwd: '/tmp',
    status,
    startedAt: '2026-01-01T00:00:00.000Z',
    exitCode: status === 'running' ? null : 0,
    timedOut: false,
    notify: true,
    wake: 'none',
    delivered: false,
    bytesOut: 0,
    bytesErr: 0,
    logTruncated: false,
  }
}

const output: TaskOutput = {
  taskId: 'task-1',
  stdout: 'hello',
  stderr: '',
  truncated: false,
  bytesOut: 5,
  bytesErr: 0,
  logTruncated: false,
}

function fakeRegistry(): {
  api: TaskRegistry
  list: ReturnType<typeof vi.fn>
  readOutput: ReturnType<typeof vi.fn>
  kill: ReturnType<typeof vi.fn>
  get: ReturnType<typeof vi.fn>
} {
  const running = task('task-1')
  const settled = task('task-2', 'done')
  const known = new Map<string, TaskSummary>([
    [running.id, running],
    [settled.id, settled],
  ])
  const list = vi.fn((sessionId?: string) =>
    [...known.values()].filter((row) => !sessionId || row.sessionId === sessionId),
  )
  const readOutput = vi.fn(async (id: string) => (id === 'task-1' ? output : undefined))
  const kill = vi.fn((id: string) => {
    const found = known.get(id)
    if (!found) return { ok: false, reason: 'unknown task' }
    if (found.status !== 'running')
      return { ok: false, task: found, reason: 'task already settled' }
    return { ok: true, task: found }
  })
  const get = vi.fn((id: string) => known.get(id))
  const api = { list, output: readOutput, kill, get } as unknown as TaskRegistry
  return { api, list, readOutput, kill, get }
}

async function harness(options: { disabled?: boolean; loopback?: boolean } = {}): Promise<{
  base: string
  api: ReturnType<typeof fakeRegistry>
}> {
  const api = fakeRegistry()
  const deps: TaskRouteDeps = {
    api: () => (options.disabled ? undefined : api.api),
    loopback: options.loopback ?? true,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleTaskRoutes(req, res, url, deps)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false })
      })
      .catch((err: unknown) => {
        sendJson(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
      })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, api }
}

async function post(base: string, path: string, body: unknown = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

describe('tasks route gates', () => {
  it('refuses a non-loopback caller on reads and on the kill switch', async () => {
    const h = await harness({ loopback: false })
    expect((await fetch(`${h.base}/tasks`)).status).toBe(403)
    expect((await fetch(`${h.base}/tasks/output?taskId=task-1`)).status).toBe(403)
    expect((await post(h.base, '/tasks/kill', { taskId: 'task-1' })).status).toBe(403)
    expect(h.api.kill).not.toHaveBeenCalled()
  })

  it('answers 503 when the tasks module is disabled', async () => {
    const h = await harness({ disabled: true })
    expect((await fetch(`${h.base}/tasks`)).status).toBe(503)
    expect((await fetch(`${h.base}/tasks/output?taskId=task-1`)).status).toBe(503)
    expect((await post(h.base, '/tasks/kill', { taskId: 'task-1' })).status).toBe(503)
  })

  it('ignores paths outside /tasks', async () => {
    const h = await harness()
    expect((await fetch(`${h.base}/other`)).status).toBe(404)
  })
})

describe('tasks route reads', () => {
  it('lists tasks, narrowing by sessionId when supplied', async () => {
    const h = await harness()
    const all = await fetch(`${h.base}/tasks`)
    expect(all.status).toBe(200)
    const allBody = (await all.json()) as { ok: boolean; tasks: TaskSummary[] }
    expect(allBody.ok).toBe(true)
    expect(allBody.tasks.map((row) => row.id)).toEqual(['task-1', 'task-2'])
    expect(h.api.list).toHaveBeenCalledWith(undefined)

    const filtered = await fetch(`${h.base}/tasks?sessionId=s1`)
    expect(filtered.status).toBe(200)
    expect(h.api.list).toHaveBeenLastCalledWith('s1')
  })

  it('returns task output and clamps the byte budget', async () => {
    const h = await harness()
    const missing = await fetch(`${h.base}/tasks/output`)
    expect(missing.status).toBe(400)

    const unknown = await fetch(`${h.base}/tasks/output?taskId=nope`)
    expect(unknown.status).toBe(404)

    const low = await fetch(`${h.base}/tasks/output?taskId=task-1&maxBytes=10`)
    expect(low.status).toBe(200)
    expect(await low.json()).toMatchObject({ ok: true, output: { stdout: 'hello' } })
    expect(h.api.readOutput).toHaveBeenLastCalledWith('task-1', 512)

    const high = await fetch(`${h.base}/tasks/output?taskId=task-1&maxBytes=999999`)
    expect(high.status).toBe(200)
    expect(h.api.readOutput).toHaveBeenLastCalledWith('task-1', 262_144)

    const fallback = await fetch(`${h.base}/tasks/output?taskId=task-1&maxBytes=nope`)
    expect(fallback.status).toBe(200)
    expect(h.api.readOutput).toHaveBeenLastCalledWith('task-1', 16_384)
  })

  it('404s an unknown /tasks subpath and unsupported method', async () => {
    const h = await harness()
    expect((await fetch(`${h.base}/tasks/unknown`)).status).toBe(404)
    expect((await fetch(`${h.base}/tasks/kill`)).status).toBe(404)
  })
})

describe('tasks kill switch', () => {
  it('kills a running task', async () => {
    const h = await harness()
    const res = await post(h.base, '/tasks/kill', { taskId: 'task-1' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, task: { id: 'task-1' } })
    expect(h.api.kill).toHaveBeenCalledWith('task-1')
  })

  it('distinguishes an unknown task (404) from an already settled one (409)', async () => {
    const h = await harness()
    const unknown = await post(h.base, '/tasks/kill', { taskId: 'missing' })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ ok: false, message: 'unknown task' })

    const settled = await post(h.base, '/tasks/kill', { taskId: 'task-2' })
    expect(settled.status).toBe(409)
    expect(await settled.json()).toMatchObject({ ok: false, message: 'task already settled' })
  })

  it('validates the kill body and rejects an oversized one', async () => {
    const h = await harness()
    expect((await post(h.base, '/tasks/kill', {})).status).toBe(400)
    expect((await post(h.base, '/tasks/kill', { taskId: '   ' })).status).toBe(400)
    expect((await post(h.base, '/tasks/kill', [])).status).toBe(400)
    expect((await post(h.base, '/tasks/kill', '{bad')).status).toBe(400)

    const huge = JSON.stringify({ taskId: 'task-1', pad: 'x'.repeat(70_000) })
    expect((await post(h.base, '/tasks/kill', huge)).status).toBe(413)
    expect(h.api.kill).not.toHaveBeenCalled()
  })
})
