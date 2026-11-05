/**
 * `/plan/*`: the desktop's create/edit path for the plan the model also works on.
 *
 * The plan plugin owns the rules (`mutations.ts`) and the disk/emit half
 * (`service.ts`). These routes only translate HTTP: no invariant lives here, so
 * a UI edit and a model edit cannot drift. The module api is reached through
 * `feed.moduleApi('plan')`; with the plan module off every route answers 503
 * rather than pretending there is no plan.
 *
 * The response carries the whole plan so the client can update its cache even
 * before the `plan_updated` frame arrives. The plugin still emits that frame, so
 * a second client (or a reconnecting one) converges on the same state.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'
import type { PlanStage, PlanStatus, PlanTodoStatus } from '../plugins/plan-goal/store.js'
import type { PlanService } from '../plugins/plan/service.js'

const MAX_BODY = 1 << 20

export interface PlanRouteDeps {
  api: () => PlanService | undefined
  currentSessionId: () => string | undefined
}

const TODO_STATUSES: readonly PlanTodoStatus[] = [
  'pending',
  'in_progress',
  'completed',
  'skipped',
]
const STAGES: readonly PlanStage[] = ['locate', 'implement', 'verify']
const PLAN_STATUSES: readonly PlanStatus[] = ['active', 'paused', 'done', 'cleared']

function fail(res: ServerResponse, message: string, status = 400): void {
  sendJson(res, status, { ok: false, message })
}

function asStatus(value: unknown): PlanTodoStatus | undefined {
  return TODO_STATUSES.includes(value as PlanTodoStatus)
    ? (value as PlanTodoStatus)
    : undefined
}

function asStage(value: unknown): PlanStage | undefined {
  return STAGES.includes(value as PlanStage) ? (value as PlanStage) : undefined
}

function asPlanStatus(value: unknown): PlanStatus | undefined {
  return PLAN_STATUSES.includes(value as PlanStatus) ? (value as PlanStatus) : undefined
}

async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  try {
    const body = await readJsonObject(req, MAX_BODY)
    if (!body) fail(res, 'body must be a JSON object')
    return body
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      fail(res, err.message, 413)
      return undefined
    }
    throw err
  }
}

function sessionOf(body: Record<string, unknown>, deps: PlanRouteDeps): string {
  const fromBody = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  return fromBody || (deps.currentSessionId() ?? '').trim()
}

export async function handlePlanRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: PlanRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (
    path !== '/plan' &&
    path !== '/plan/create' &&
    path !== '/plan/todo' &&
    path !== '/plan/status'
  )
    return false

  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message: 'plan module is disabled; enable it in /modules to read or edit plans',
    })
    return true
  }

  // ---- GET /plan?sessionId= ---------------------------------------------
  if (path === '/plan' && req.method === 'GET') {
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim() || deps.currentSessionId()
    if (!sessionId) {
      fail(res, 'sessionId required: no current session and none supplied')
      return true
    }
    try {
      const plan = await api.read(sessionId)
      sendJson(res, 200, { ok: true, plan: plan && plan.status !== 'cleared' ? plan : null })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  if (req.method !== 'POST') {
    fail(res, 'method not allowed', 405)
    return true
  }

  const body = await readBody(req, res)
  if (!body) return true
  const sessionId = sessionOf(body, deps)
  if (!sessionId) {
    fail(res, 'sessionId required: no current session and none supplied')
    return true
  }

  // ---- POST /plan/create { objective, kind?, title? } --------------------
  // `/plan <目标>` creates the scaffold directly (no model turn), matching the
  // web command; the plugin still emits `plan_updated` for every open client.
  if (path === '/plan/create') {
    const objective = typeof body.objective === 'string' ? body.objective.trim() : ''
    if (!objective) {
      fail(res, 'objective required')
      return true
    }
    const kind =
      body.kind === 'project' || body.kind === 'feature' || body.kind === 'problem'
        ? body.kind
        : undefined
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    try {
      const result = await api.create(
        { objective, ...(kind ? { kind } : {}), ...(title ? { title } : {}) },
        sessionId,
      )
      if (!result.ok) {
        fail(res, result.error)
        return true
      }
      sendJson(res, 200, { ok: true, plan: result.plan })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  // ---- POST /plan/todo { op, ... } --------------------------------------
  if (path === '/plan/todo') {
    const op = String(body.op ?? '').trim()
    try {
      if (op === 'add') {
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        if (!title) {
          fail(res, 'title required')
          return true
        }
        const parentId = typeof body.parentId === 'string' ? body.parentId.trim() : ''
        const kind = body.kind === 'group' ? 'group' : body.kind === 'task' ? 'task' : undefined
        const result = await api.addTodo(
          {
            title,
            ...(parentId ? { parentId } : {}),
            ...(kind ? { kind } : {}),
            ...(asStage(body.stage) ? { stage: asStage(body.stage) } : {}),
            ...(typeof body.mustComplete === 'boolean'
              ? { mustComplete: body.mustComplete }
              : {}),
          },
          sessionId,
        )
        if (!result.ok) {
          fail(res, result.error)
          return true
        }
        sendJson(res, 200, { ok: true, plan: result.plan })
        return true
      }

      if (op === 'update') {
        const todoId = typeof body.todoId === 'string' ? body.todoId.trim() : ''
        if (!todoId) {
          fail(res, 'todoId required')
          return true
        }
        const status = asStatus(body.status)
        if (body.status !== undefined && !status) {
          fail(res, `invalid status: ${String(body.status)}`)
          return true
        }
        const stage = asStage(body.stage)
        if (body.stage !== undefined && !stage) {
          fail(res, `invalid stage: ${String(body.stage)}`)
          return true
        }
        const result = await api.updateTodo(
          {
            todoId,
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
            ...(status ? { status } : {}),
            ...(stage ? { stage } : {}),
          },
          sessionId,
        )
        if (!result.ok) {
          fail(res, result.error)
          return true
        }
        sendJson(res, 200, { ok: true, plan: result.plan })
        return true
      }

      if (op === 'delete') {
        const todoId = typeof body.todoId === 'string' ? body.todoId.trim() : ''
        if (!todoId) {
          fail(res, 'todoId required')
          return true
        }
        const result = await api.deleteTodo(todoId, sessionId)
        if (!result.ok) {
          fail(res, result.error)
          return true
        }
        sendJson(res, 200, { ok: true, plan: result.plan, deleted: result.deleted })
        return true
      }

      fail(res, `unknown op: ${op || '(empty)'}`)
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  // ---- POST /plan/status { status } -------------------------------------
  if (path === '/plan/status') {
    const status = asPlanStatus(body.status)
    if (!status) {
      fail(res, `invalid status: ${String(body.status)}`)
      return true
    }
    try {
      const result =
        status === 'cleared' ? await api.clear(sessionId) : await api.setStatus(status, sessionId)
      if (!result.ok) {
        fail(res, result.error)
        return true
      }
      sendJson(res, 200, { ok: true, plan: result.plan })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  return false
}
