/**
 * `/schedules/*`: the 任务 panel's view of scheduled jobs.
 *
 * The registry belongs to the bundled `scheduler` module (declared with `api:
 * jobs`), so these routes reach it through `feed.moduleApi('scheduler')` and
 * answer 503 when the module is off — the same rule `/tasks` and the workflow
 * routes follow. A row is a `SchedulerJob` verbatim: the panel and the model
 * cannot disagree about when a task will run.
 *
 * A schedule can START a conversation, so these are loopback-only. The host
 * binds 127.0.0.1 by default, but `WAW_TUI_HOST_BIND` can widen that, and a
 * remote control plane on a LAN is not a feature.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'
import type { Scheduler, SchedulerJob } from '../agent/scheduler.js'

const MAX_BODY = 1 << 16

export interface SchedulerRouteDeps {
  /** The module's api, or undefined when the module is off/absent. */
  api: () => Scheduler | undefined
  loopback: boolean
}

function apiOr503(res: ServerResponse, deps: SchedulerRouteDeps): Scheduler | undefined {
  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message: 'scheduler module is disabled; enable it in /modules to read scheduled tasks',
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

function positive(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** True when the request was a schedule route and has been answered. */
export async function handleSchedulerRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: SchedulerRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/schedules')) return false
  if (!deps.loopback) {
    fail(res, 'scheduled tasks are controlled from this machine only', 403)
    return true
  }

  // ---- GET /schedules?sessionId= ----------------------------------------
  if (path === '/schedules' && req.method === 'GET') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
    const jobs = sessionId ? api.list().filter((job) => job.sessionId === sessionId) : api.list()
    const pending = jobs.filter((job) => job.status === 'scheduled').length
    sendJson(res, 200, { ok: true, pending, jobs })
    return true
  }

  // ---- POST /schedules { task, runAt|delayMs, intervalMs?, sessionId? } --
  if (path === '/schedules' && req.method === 'POST') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true
    const task = typeof body.task === 'string' ? body.task.trim() : ''
    if (!task) {
      fail(res, 'task required')
      return true
    }
    const runAt = typeof body.runAt === 'number' ? body.runAt : Number(body.runAt)
    const delayMs = positive(body.delayMs)
    if (!Number.isFinite(runAt) && delayMs === undefined) {
      fail(res, 'runAt (epoch ms) or delayMs required')
      return true
    }
    const intervalMs = positive(body.intervalMs)
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    try {
      const job: SchedulerJob = api.schedule({
        ...(id ? { id } : {}),
        task,
        ...(delayMs !== undefined ? { delayMs } : { runAt }),
        ...(intervalMs ? { intervalMs } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
      sendJson(res, 200, { ok: true, job })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err))
    }
    return true
  }

  // ---- POST /schedules/cancel { id } ------------------------------------
  if (path === '/schedules/cancel' && req.method === 'POST') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (!id) {
      fail(res, 'id required')
      return true
    }
    const removed = api.cancel(id)
    const job = api.list().find((row) => row.id === id)
    if (!removed && !job) {
      fail(res, `unknown schedule ${id}`, 404)
      return true
    }
    // A job that already fired or was cancelled answers `removed: false` plus the
    // row's real status, so the panel refreshes instead of guessing.
    sendJson(res, 200, { ok: true, removed, job })
    return true
  }

  fail(res, `not found: ${path}`, 404)
  return true
}
