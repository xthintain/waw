/**
 * `/tasks/*`: the panel's read side of background tasks.
 *
 * The registry belongs to the bundled `tasks` module (declared with `api:
 * tasks`), so these routes reach it through `feed.moduleApi('tasks')` and answer
 * 503 when the module is off — the same rule the workflow and plan routes
 * follow. No task state is invented here: a row is a `TaskSummary` verbatim, so
 * the panel and the model cannot disagree about what happened.
 *
 * These are the only routes that can STOP a process, so they are loopback-only.
 * The host binds 127.0.0.1 by default, but `WAW_TUI_HOST_BIND` can widen that,
 * and an open kill switch on a LAN is not a feature.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'
import type { TaskRegistry } from '../agent/task-registry.js'

const MAX_BODY = 1 << 16
const DEFAULT_OUTPUT_BYTES = 16_384
const MAX_OUTPUT_BYTES = 262_144

export interface TaskRouteDeps {
  /** The module's api, or undefined when the module is off/absent. */
  api: () => TaskRegistry | undefined
  loopback: boolean
}

function apiOr503(res: ServerResponse, deps: TaskRouteDeps): TaskRegistry | undefined {
  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message: 'tasks module is disabled; enable it in /modules to read tasks',
    })
  }
  return api
}

function fail(res: ServerResponse, message: string, status = 400): void {
  sendJson(res, status, { ok: false, message })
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

function byteBudget(raw: string | null): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_OUTPUT_BYTES
  return Math.min(MAX_OUTPUT_BYTES, Math.max(512, Math.floor(n)))
}

/** True when the request was a task route and has been answered. */
export async function handleTaskRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: TaskRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/tasks')) return false
  if (!deps.loopback) {
    fail(res, 'background tasks are controlled from this machine only', 403)
    return true
  }

  // ---- GET /tasks?sessionId= --------------------------------------------
  if (path === '/tasks' && req.method === 'GET') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
    sendJson(res, 200, { ok: true, tasks: api.list(sessionId || undefined) })
    return true
  }

  // ---- GET /tasks/output?taskId=&maxBytes= ------------------------------
  if (path === '/tasks/output' && req.method === 'GET') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const taskId = (url.searchParams.get('taskId') ?? '').trim()
    if (!taskId) {
      fail(res, 'taskId required')
      return true
    }
    const output = await api.output(taskId, byteBudget(url.searchParams.get('maxBytes')))
    if (!output) {
      fail(res, `unknown task ${taskId}`, 404)
      return true
    }
    sendJson(res, 200, { ok: true, output })
    return true
  }

  // ---- POST /tasks/kill { taskId } --------------------------------------
  if (path === '/tasks/kill' && req.method === 'POST') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true
    const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
    if (!taskId) {
      fail(res, 'taskId required')
      return true
    }
    const killed = api.kill(taskId)
    if (!killed.ok) {
      // 404 for an id nobody knows, 409 for "it is already over" — the panel
      // shows the task's real state either way, so the distinction is only for
      // whoever reads logs.
      fail(res, killed.reason ?? 'task could not be killed', killed.task ? 409 : 404)
      return true
    }
    sendJson(res, 200, { ok: true, task: api.get(taskId) ?? killed.task })
    return true
  }

  fail(res, `not found: ${path}`, 404)
  return true
}
