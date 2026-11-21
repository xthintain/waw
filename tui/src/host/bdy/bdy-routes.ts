/**
 * `/tree/*`: the desktop's project timeline (snapshots, restore, fork).
 *
 * These routes REWRITE user files (a restore replaces the working tree with a
 * node's manifest), so they answer on loopback only, exactly like the SSE and
 * attachment routes. The work itself lives in `bdy-timeline.ts`; this module
 * only parses the request, maps failures to status codes, and shapes the reply.
 *
 * `GET  /tree/nodes?location=`     list nodes + which one HEAD points at
 * `POST /tree/init`                { location } — create/resume an engineering tree
 * `POST /tree/bootstrap`           { location, projectId?, title? } — auto init + first snapshot
 * `POST /tree/snapshot`            { location, sessionId, message, parentId? }
 * `POST /tree/restore`             { location, commitId, projectId? }
 * `GET  /tree/branches/pending?location=`
 * `POST /tree/branches/consume`    { location, projectId? }
 * `POST /tree/repair`              { location, projectId?, stage, message, nodeCount? }
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJson, sendJson } from '../http-io.js'
import { TimelineConflict, TimelineStageError, type TimelineService } from './bdy-timeline.js'

/**
 * Only the calls these routes make. The narrow shape lets the route tests
 * stand in a fake timeline without spawning bdy-core (same pattern as the
 * netdisk routes' `Pick<BdyService, ...>`).
 */
export type TreeRouteTimeline = Pick<
  TimelineService,
  | 'available'
  | 'unavailableReason'
  | 'list'
  | 'snapshot'
  | 'restore'
  | 'initProject'
  | 'bootstrapProject'
  | 'pendingBranches'
  | 'consumeBranches'
  | 'repairProject'
>

export interface TreeRouteDeps {
  timeline: TreeRouteTimeline
  loopback: boolean
}

function fail(res: ServerResponse, message: string, status = 400, extra = {}): void {
  sendJson(res, status, { ok: false, message, ...extra })
}

function statusOf(error: unknown): number {
  return error instanceof TimelineConflict ? 409 : 400
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function handleTreeRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: TreeRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/tree/')) return false
  if (!deps.loopback) {
    fail(res, '时间线只在宿主机本机可用', 403)
    return true
  }
  if (!deps.timeline.available()) {
    // 503 with `available:false` is the UI's switch: it hides the entry and
    // shows the build command instead of offering a button that cannot work.
    fail(res, deps.timeline.unavailableReason(), 503, { available: false })
    return true
  }

  if (path === '/tree/nodes') {
    if (req.method !== 'GET') return methodNotAllowed(res)
    const location = url.searchParams.get('location') ?? ''
    try {
      const list = await deps.timeline.list(location)
      sendJson(res, 200, { ok: true, available: true, ...list })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  if (path === '/tree/snapshot') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as {
      location?: unknown
      sessionId?: unknown
      message?: unknown
      parentId?: unknown
    }
    const location = typeof body.location === 'string' ? body.location : ''
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const message = typeof body.message === 'string' ? body.message : ''
    const parentId = typeof body.parentId === 'string' ? body.parentId.trim() : ''
    if (!sessionId) {
      fail(res, '缺少会话 id：快照要同时保存当前对话')
      return true
    }
    try {
      const node = await deps.timeline.snapshot({
        location,
        sessionId,
        message,
        ...(parentId ? { parentId } : {}),
      })
      const list = await deps.timeline.list(location)
      sendJson(res, 200, { ok: true, node, forked: Boolean(node.forked), ...list })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  if (path === '/tree/init') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { location?: unknown }
    const location = typeof body.location === 'string' ? body.location.trim() : ''
    if (!location) {
      fail(res, 'location is required')
      return true
    }
    try {
      const result = await deps.timeline.initProject(location)
      sendJson(res, 200, { ok: true, available: true, ...result })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  if (path === '/tree/bootstrap') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as {
      location?: unknown
      projectId?: unknown
      title?: unknown
    }
    const location = typeof body.location === 'string' ? body.location.trim() : ''
    if (!location) {
      fail(res, 'location is required')
      return true
    }
    try {
      const result = await deps.timeline.bootstrapProject({
        location,
        ...(typeof body.projectId === 'string' && body.projectId.trim()
          ? { projectId: body.projectId.trim() }
          : {}),
        ...(typeof body.title === 'string' && body.title.trim()
          ? { title: body.title.trim() }
          : {}),
      })
      sendJson(res, 200, { ok: true, available: true, ...result })
    } catch (error) {
      if (error instanceof TimelineStageError) {
        // The stage and `initialized` tell the desktop whether a repair run is
        // meaningful (the tree exists, only the snapshot failed) or not.
        fail(res, error.message, statusOf(error), {
          stage: error.stage,
          initialized: error.initialized,
        })
      } else {
        fail(res, messageOf(error), statusOf(error))
      }
    }
    return true
  }

  if (path === '/tree/branches/pending') {
    if (req.method !== 'GET') return methodNotAllowed(res)
    const location = url.searchParams.get('location') ?? ''
    try {
      const result = await deps.timeline.pendingBranches(location)
      sendJson(res, 200, { ok: true, available: true, ...result })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  if (path === '/tree/branches/consume') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { location?: unknown; projectId?: unknown }
    const location = typeof body.location === 'string' ? body.location.trim() : ''
    if (!location) {
      fail(res, 'location is required')
      return true
    }
    try {
      const result = await deps.timeline.consumeBranches(
        location,
        typeof body.projectId === 'string' && body.projectId.trim()
          ? body.projectId.trim()
          : undefined,
      )
      sendJson(res, 200, { ok: true, available: true, ...result })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  if (path === '/tree/repair') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as {
      location?: unknown
      projectId?: unknown
      stage?: unknown
      message?: unknown
      nodeCount?: unknown
    }
    const location = typeof body.location === 'string' ? body.location.trim() : ''
    const stage = typeof body.stage === 'string' ? body.stage.trim() : ''
    if (!location || !stage) {
      fail(res, 'location and stage are required')
      return true
    }
    try {
      const result = await deps.timeline.repairProject({
        location,
        stage,
        message: typeof body.message === 'string' ? body.message : '',
        ...(typeof body.projectId === 'string' && body.projectId.trim()
          ? { projectId: body.projectId.trim() }
          : {}),
        ...(typeof body.nodeCount === 'number' && Number.isFinite(body.nodeCount)
          ? { nodeCount: body.nodeCount }
          : {}),
      })
      sendJson(res, 200, { ok: true, available: true, ...result })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  if (path === '/tree/restore') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as {
      location?: unknown
      commitId?: unknown
      projectId?: unknown
    }
    const location = typeof body.location === 'string' ? body.location : ''
    const commitId = typeof body.commitId === 'string' ? body.commitId.trim() : ''
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''
    try {
      const result = await deps.timeline.restore({
        location,
        commitId,
        ...(projectId ? { projectId } : {}),
      })
      const list = await deps.timeline.list(location)
      sendJson(res, 200, { ok: true, ...result, ...list })
    } catch (error) {
      fail(res, messageOf(error), statusOf(error))
    }
    return true
  }

  return false
}

function methodNotAllowed(res: ServerResponse): true {
  fail(res, 'method not allowed', 405)
  return true
}
