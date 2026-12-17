/**
 * Parallel child sessions over HTTP.
 *
 * A child is a real conversation with its own JSONL file and its own run, but
 * the desktop never lists it as a top-level chat: the tray and the right rail
 * fetch it by parent. These routes are the only path to it, so the coordinator's
 * claims/locks stay behind the feed and the host does not reimplement them.
 *
 *   POST /parallel          { parentId, prompt, modelId?, model?, reasoningEffort? }
 *   GET  /parallel          ?parentId=  — live + persisted children of a parent
 *   GET  /parallel/one      ?childId=   — one child record
 *   POST /parallel/cancel   { childId }
 *   POST /parallel/seen     { childId }
 *   POST /parallel/remove   { childId } — cancel, drop JSONL + meta row
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HostDeps } from './host-deps.js'
import { readJson, sendJson } from './http-io.js'
import { deleteMetaSession, listChildMetaSessions } from '../local/meta-db.js'
import { deleteSessionFile, loadSession } from '../local/history.js'
import type { ParallelTask } from '../feed/parallel/types.js'

function coldTask(meta: ReturnType<typeof listChildMetaSessions>[number]): ParallelTask {
  return (
    meta.parallel ?? {
      id: meta.id,
      parentId: meta.parentId ?? '',
      title: meta.title || '并行任务',
      prompt: '',
      status: 'interrupted',
      createdAt: meta.createdAt,
      startedAt: meta.createdAt,
      files: [],
      conflicts: [],
      locks: [],
      summarySource: 'none',
    }
  )
}

export async function handleParallelRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
  opts: { loopback?: boolean } = {},
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (!path.startsWith('/parallel')) return false
  if (opts.loopback === false) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }
  const feed = deps.session.feed

  if (req.method === 'POST' && path === '/parallel') {
    const body = (await readJson(req)) as {
      parentId?: string
      prompt?: string
      modelId?: string
      model?: string
      reasoningEffort?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      /** `aside` = a temporary `/btw` conversation, not a delegated task. */
      mode?: string
      /** The card's name, when the client knows it (the typed command). */
      title?: string
    }
    const parentId = typeof body.parentId === 'string' ? body.parentId : ''
    const prompt = typeof body.prompt === 'string' ? body.prompt : ''
    if (!parentId || !prompt.trim()) {
      sendJson(res, 400, { ok: false, message: 'parentId and prompt are required' })
      return true
    }
    if (
      typeof body.baseUrl === 'string' &&
      body.baseUrl.trim() &&
      !(typeof body.apiKey === 'string' && body.apiKey.trim())
    ) {
      sendJson(res, 400, { ok: false, message: 'apiKey required when overriding baseUrl' })
      return true
    }
    const result = (await feed.parallelCreate?.(parentId, prompt, {
      ...(body.modelId ? { modelId: body.modelId } : {}),
      ...(body.model ? { model: body.model } : {}),
      ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}),
      // The endpoint travels with the child for the same reason it travels with
      // a run: the process-wide pointer may belong to another client.
      ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
      ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
      ...(body.wireFormat === 'openai_chat' ||
      body.wireFormat === 'openai_responses' ||
      body.wireFormat === 'anthropic_messages'
        ? { wireFormat: body.wireFormat }
        : {}),
      ...(body.mode === 'aside' ? { aside: true } : {}),
      ...(typeof body.title === 'string' && body.title.trim() ? { title: body.title.trim() } : {}),
    })) ?? { ok: false, message: 'parallel sessions unavailable' }
    sendJson(res, result.ok ? 200 : 409, result)
    return true
  }

  // ---- GET /parallel/all --------------------------------------------------
  // Every child this process holds, across parents. A reconnecting client
  // restored its children parent by parent only because it had to name the
  // parent; this is the snapshot that does not need one.
  //
  // Loaded states only: a child that was never hydrated is still discoverable by
  // its parent through `GET /parallel?parentId=`, which merges the cold meta
  // rows. Answering from one place and claiming completeness would silently
  // drop those.
  if (req.method === 'GET' && path === '/parallel/all') {
    await feed.parallelHydrate?.()
    sendJson(res, 200, { ok: true, tasks: feed.parallelAll?.() ?? [] })
    return true
  }

  if (req.method === 'GET' && path === '/parallel') {
    const parentId = url.searchParams.get('parentId') ?? ''
    if (!parentId) {
      sendJson(res, 400, { ok: false, message: 'parentId required' })
      return true
    }
    await feed.parallelHydrate?.()
    const live = feed.parallelList?.(parentId) ?? []
    const liveIds = new Set(live.map((task) => task.id))
    // Cold children are the half that makes the record survive a restart. The
    // meta row is the cache; a missing row simply means no tray entry yet.
    const cold = listChildMetaSessions(deps.configDir, parentId)
      .filter((meta) => !liveIds.has(meta.id))
      .map(coldTask)
    const tasks = [...live, ...cold].sort((a, b) => a.createdAt - b.createdAt)
    sendJson(res, 200, { tasks })
    return true
  }

  if (req.method === 'GET' && path === '/parallel/one') {
    const childId = url.searchParams.get('childId') ?? url.searchParams.get('id') ?? ''
    if (!childId) {
      sendJson(res, 400, { ok: false, message: 'childId required' })
      return true
    }
    const live = feed.parallelOne?.(childId)
    if (live) {
      sendJson(res, 200, { task: live })
      return true
    }
    const file = await loadSession(deps.configDir, childId).catch(() => null)
    if (!file?.meta.parallel) {
      sendJson(res, 404, { ok: false, message: 'unknown child session' })
      return true
    }
    sendJson(res, 200, { task: file.meta.parallel })
    return true
  }

  if (req.method === 'POST' && path === '/parallel/cancel') {
    const body = (await readJson(req)) as { childId?: string }
    const childId = typeof body.childId === 'string' ? body.childId : ''
    const ok = childId ? (feed.parallelCancel?.(childId) ?? false) : false
    sendJson(res, ok ? 200 : 404, { ok })
    return true
  }

  if (req.method === 'POST' && path === '/parallel/seen') {
    const body = (await readJson(req)) as { childId?: string }
    const childId = typeof body.childId === 'string' ? body.childId : ''
    const ok = childId ? (feed.parallelSeen?.(childId) ?? false) : false
    sendJson(res, ok ? 200 : 404, { ok })
    return true
  }

  if (req.method === 'POST' && path === '/parallel/remove') {
    const body = (await readJson(req)) as { childId?: string }
    const childId = typeof body.childId === 'string' ? body.childId : ''
    if (!childId) {
      sendJson(res, 400, { ok: false, message: 'childId required' })
      return true
    }
    // A cold child has no in-memory state; removing its record must still work.
    const live = (await feed.parallelRemove?.(childId)) ?? false
    if (!live) await deleteSessionFile(deps.configDir, childId)
    deleteMetaSession(deps.configDir, childId)
    sendJson(res, 200, { ok: true })
    return true
  }

  return false
}
