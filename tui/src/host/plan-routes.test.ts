/**
 * `/plan/*` host routes: HTTP shape over the plan service.
 *
 * Covers module-disabled 503, read/create/todo/status flows, validation
 * failures, method and body guards, and that a traversal-looking session id is
 * normalized to a safe per-session file instead of escaping `.waw/plans`.
 */
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPlanService, type PlanService } from '../plugins/plan/service.js'
import type { Plan } from '../plugins/plan/store.js'
import { handlePlanRoutes, type PlanRouteDeps } from './plan-routes.js'
import { sendJson } from './http-io.js'

const servers: Array<{ close: () => Promise<void> }> = []
const dirs: string[] = []

interface Harness {
  base: string
  root: string
  service: PlanService
  changes: Array<{ plan: Plan | null; sessionId?: string }>
}

async function harness(
  options: { disabled?: boolean; currentSession?: string } = {},
): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'waw-plan-routes-'))
  dirs.push(root)
  const changes: Array<{ plan: Plan | null; sessionId?: string }> = []
  const service = createPlanService(root, (plan, sessionId) => {
    changes.push({ plan, sessionId })
  })
  const deps: PlanRouteDeps = {
    api: () => (options.disabled ? undefined : service),
    currentSessionId: () => options.currentSession,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handlePlanRoutes(req, res, url, deps)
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
  return { base: `http://127.0.0.1:${port}`, root, service, changes }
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
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('plan routes module and request guards', () => {
  it('answers 503 for every plan route when the module is disabled', async () => {
    const h = await harness({ disabled: true })
    const get = await fetch(`${h.base}/plan?sessionId=s1`)
    expect(get.status).toBe(503)
    const create = await post(h.base, '/plan/create', { sessionId: 's1', objective: 'x' })
    expect(create.status).toBe(503)
    const todo = await post(h.base, '/plan/todo', { sessionId: 's1', op: 'add', title: 'x' })
    expect(todo.status).toBe(503)
    const status = await post(h.base, '/plan/status', { sessionId: 's1', status: 'paused' })
    expect(status.status).toBe(503)
  })

  it('requires a session id on read and POST routes', async () => {
    const h = await harness()
    expect((await fetch(`${h.base}/plan`)).status).toBe(400)
    const res = await post(h.base, '/plan/create', { objective: 'do it' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      ok: false,
      message: expect.stringContaining('sessionId'),
    })
  })

  it('rejects non-POST mutations and non-object JSON bodies', async () => {
    const h = await harness({ currentSession: 's1' })
    expect((await fetch(`${h.base}/plan/create`)).status).toBe(405)
    const put = await fetch(`${h.base}/plan`, { method: 'PUT' })
    expect(put.status).toBe(405)

    const array = await post(h.base, '/plan/create', [])
    expect(array.status).toBe(400)
    const malformed = await post(h.base, '/plan/create', '{not-json')
    expect(malformed.status).toBe(400)
  })

  it('rejects an oversized body with 413', async () => {
    const h = await harness({ currentSession: 's1' })
    const huge = JSON.stringify({ objective: 'x'.repeat(1 << 20) })
    const res = await post(h.base, '/plan/create', huge)
    expect(res.status).toBe(413)
  })
})

describe('plan routes CRUD', () => {
  it('creates, reads, edits and clears a plan for the current session', async () => {
    const h = await harness({ currentSession: 's1' })
    const empty = await fetch(`${h.base}/plan`)
    expect(empty.status).toBe(200)
    expect(await empty.json()).toMatchObject({ ok: true, plan: null })

    const created = await post(h.base, '/plan/create', {
      objective: '实现计划面板',
      kind: 'feature',
      title: '计划面板',
    })
    expect(created.status).toBe(200)
    const createdBody = (await created.json()) as { ok: boolean; plan: Plan }
    expect(createdBody.ok).toBe(true)
    expect(createdBody.plan.title).toBe('计划面板')
    expect(createdBody.plan.sessionId).toBe('s1')
    expect(createdBody.plan.todos.length).toBeGreaterThan(0)

    const read = await fetch(`${h.base}/plan`)
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ ok: true, plan: { title: '计划面板' } })

    const added = await post(h.base, '/plan/todo', {
      op: 'add',
      title: '写测试',
      kind: 'task',
      stage: 'verify',
    })
    expect(added.status).toBe(200)
    const addedBody = (await added.json()) as { ok: boolean; plan: Plan }
    const todo = addedBody.plan.todos.find((row) => row.title === '写测试')
    expect(todo).toBeDefined()
    expect(todo?.stage).toBe('verify')

    const updated = await post(h.base, '/plan/todo', {
      op: 'update',
      todoId: todo!.id,
      status: 'completed',
    })
    expect(updated.status).toBe(200)
    expect(
      ((await updated.json()) as { plan: Plan }).plan.todos.find((row) => row.id === todo!.id)
        ?.status,
    ).toBe('completed')

    const deleted = await post(h.base, '/plan/todo', { op: 'delete', todoId: todo!.id })
    expect(deleted.status).toBe(200)
    const deletedBody = (await deleted.json()) as { ok: boolean; plan: Plan; deleted: number }
    expect(deletedBody.deleted).toBe(1)
    expect(deletedBody.plan.todos.some((row) => row.id === todo!.id)).toBe(false)

    const paused = await post(h.base, '/plan/status', { status: 'paused' })
    expect(paused.status).toBe(200)
    expect(((await paused.json()) as { plan: Plan }).plan.status).toBe('paused')

    const cleared = await post(h.base, '/plan/status', { status: 'cleared' })
    expect(cleared.status).toBe(200)
    expect(((await cleared.json()) as { plan: Plan | null }).plan).toBeNull()
    expect(h.changes.length).toBeGreaterThan(0)
  })

  it('validates create, todo and status payloads', async () => {
    const h = await harness({ currentSession: 's1' })
    expect((await post(h.base, '/plan/create', { objective: '   ' })).status).toBe(400)

    await post(h.base, '/plan/create', { objective: '检查校验' })
    expect((await post(h.base, '/plan/todo', { op: 'add', title: '' })).status).toBe(400)
    expect((await post(h.base, '/plan/todo', { op: 'update', todoId: 'missing' })).status).toBe(400)
    expect(
      (await post(h.base, '/plan/todo', { op: 'update', todoId: 't1', status: 'weird' })).status,
    ).toBe(400)
    expect(
      (await post(h.base, '/plan/todo', { op: 'update', todoId: 't1', stage: 'nope' })).status,
    ).toBe(400)
    expect((await post(h.base, '/plan/todo', { op: 'delete', todoId: '' })).status).toBe(400)
    expect((await post(h.base, '/plan/todo', { op: 'bogus' })).status).toBe(400)

    const noPlan = await post(h.base, '/plan/todo', {
      sessionId: 'empty',
      op: 'update',
      todoId: 'missing',
      status: 'completed',
    })
    expect(noPlan.status).toBe(400)
    expect(await noPlan.json()).toMatchObject({ ok: false, message: 'no active plan' })

    expect((await post(h.base, '/plan/status', { status: 'bad' })).status).toBe(400)
  })

  it('reads a plan addressed by an explicit sessionId in the body', async () => {
    const h = await harness()
    const created = await post(h.base, '/plan/create', { sessionId: 's2', objective: 'explicit' })
    expect(created.status).toBe(200)
    const read = await fetch(`${h.base}/plan?sessionId=s2`)
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ ok: true, plan: { sessionId: 's2' } })
  })

  it('normalizes a traversal-looking sessionId to the safe current file inside .waw/plans', async () => {
    const h = await harness()
    const escape = join(h.root, '..', 'escape.json')
    expect(existsSync(escape)).toBe(false)

    const created = await post(h.base, '/plan/create', {
      sessionId: '../../escape',
      objective: 'should stay inside',
    })
    expect(created.status).toBe(200)
    expect(await created.json()).toMatchObject({ ok: true, plan: { sessionId: 'current' } })
    expect(existsSync(escape)).toBe(false)
    expect(existsSync(join(h.root, '.waw', 'plans', 'current.json'))).toBe(true)

    const read = await fetch(`${h.base}/plan?sessionId=${encodeURIComponent('../../escape')}`)
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({
      ok: true,
      plan: { sessionId: 'current', objective: 'should stay inside' },
    })
  })
})
