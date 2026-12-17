import { readFile } from 'node:fs/promises'

import { type IncomingMessage, type ServerResponse } from 'node:http'

import { BodyTooLargeError, cors, readBody, sendJson } from './http-io.js'

import {
  ATTACHMENT_POLICY,
  AttachmentError,
  deleteAttachment,
  isAttachmentId,
  listAttachments,
  loadAttachment,
  saveAttachment,
} from '../local/attachments.js'

import type { DesignTree } from '@waw/shared-types'
import type { AgentEvent } from '../feed/events.js'
import type { HostDeps } from './host-deps.js'
import { HOST_PROTOCOL, HOST_SERVICE } from './host-identity.js'
import { sessionStateFrames } from './session-state.js'
import type { TaskRegistry } from '../agent/task-registry.js'

/** Attachment bytes for a download; the name is only a hint for the client. */
function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

export async function handleAssetRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
  opts: { loopback?: boolean } = {},
): Promise<boolean> {
  const { session, hub, sseClients, INSTANCE, configDir, writeSse, writeFrame } = deps
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const feed = session.feed
  if (opts.loopback === false && !(req.method === 'GET' && path === '/health')) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }
  if (req.method === 'GET' && path === '/health') {
    sendJson(
      res,
      200,
      {
        ok: true,
        ready: true,
        instance: INSTANCE,
        service: HOST_SERVICE,
        protocol: HOST_PROTOCOL,
        pid: process.pid,
      },
      { Connection: 'close' },
    )
    return true
  }

  // ---- attachments ------------------------------------------------------
  // The web agent's upload flow (init → PUT → complete) exists to talk to
  // object storage. There is no second hop here, so the host takes the bytes in
  // one request and answers with the stored record; SHA-256 dedupe is the same.
  if (req.method === 'POST' && path === '/attachments') {
    const filename = url.searchParams.get('filename') ?? ''
    let data: Buffer
    try {
      data = await readBody(req, ATTACHMENT_POLICY.maxFileBytes)
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { ok: false, code: 'too_large', message: err.message })
        return true
      }
      sendJson(res, 400, { ok: false, message: 'upload failed' })
      return true
    }
    const header = req.headers['content-type']
    try {
      const saved = await saveAttachment(configDir, {
        filename,
        contentType: typeof header === 'string' ? header : undefined,
        data,
      })
      sendJson(res, 200, { ok: true, deduped: saved.deduped, attachment: saved.attachment })
    } catch (err) {
      if (err instanceof AttachmentError) {
        sendJson(res, err.code === 'too_large' ? 413 : 400, {
          ok: false,
          code: err.code,
          message: err.message,
        })
        return true
      }
      throw err
    }
    return true
  }

  if (req.method === 'GET' && path === '/attachments') {
    sendJson(res, 200, { ok: true, attachments: await listAttachments(configDir) })
    return true
  }

  if (path.startsWith('/attachments/')) {
    const id = decodeURIComponent(path.slice('/attachments/'.length))
    if (!isAttachmentId(id)) {
      sendJson(res, 400, { ok: false, message: 'bad attachment id' })
      return true
    }
    if (req.method === 'DELETE') {
      await deleteAttachment(configDir, id)
      sendJson(res, 200, { ok: true })
      return true
    }
    if (req.method === 'GET') {
      const found = await loadAttachment(configDir, id)
      if (!found) {
        sendJson(res, 404, { ok: false, message: 'attachment not found' })
        return true
      }
      const bytes = await readFile(found.path).catch(() => null)
      if (!bytes) {
        sendJson(res, 404, { ok: false, message: 'attachment not found' })
        return true
      }
      cors(res)
      res.writeHead(200, {
        'Content-Type': found.contentType,
        'Content-Length': bytes.length,
        'Content-Disposition': contentDisposition(found.filename),
        'Cache-Control': 'private, max-age=86400, immutable',
      })
      res.end(bytes)
      return true
    }
  }

  // ---- present gallery assets -------------------------------------------
  // A `ui::present` card may name a workspace file instead of copying it into
  // the chat. The feed keeps that path only while the request is parked, so
  // this route is a preview pipe, not a file server: an unknown or expired
  // pair is a 404, and the path never leaves the process.
  if (req.method === 'GET' && path.startsWith('/present/')) {
    const rest = path.slice('/present/'.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) {
      sendJson(res, 404, { ok: false, message: 'present asset not found' })
      return true
    }
    const hitlId = decodeURIComponent(rest.slice(0, slash))
    const itemId = decodeURIComponent(rest.slice(slash + 1))
    const asset = feed.presentAsset(hitlId, itemId)
    const bytes = asset ? await readFile(asset.path).catch(() => null) : null
    if (!asset || !bytes) {
      sendJson(res, 404, { ok: false, message: 'present asset not found' })
      return true
    }
    cors(res)
    res.writeHead(200, {
      'Content-Type': asset.mime,
      'Content-Length': bytes.length,
      // The gallery is transient: caching it past the request would outlive the
      // fence that allowed reading it in the first place.
      'Cache-Control': 'private, no-store',
    })
    res.end(bytes)
    return true
  }

  if (req.method === 'GET' && path === '/events') {
    cors(res)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    // `?after=` is the explicit form; `Last-Event-ID` is what an EventSource
    // sends on its own after a reconnect, so honour both — but the header FIRST.
    // A browser retrying the original URL still carries a stale `?after=` from
    // the moment that source was created, while the header names the last frame
    // it actually applied. Letting the stale parameter win replayed frames the
    // client had applied already, and the transcript duplicated them.
    const headerId = req.headers['last-event-id']
    const rawAfter =
      (Array.isArray(headerId) ? headerId[0] : headerId) ?? url.searchParams.get('after')
    const parsedAfter = Number(Array.isArray(rawAfter) ? rawAfter[0] : rawAfter)
    // `after=-1` means "only frames published from now on". The client asks for
    // it after an instance switch: the transcript is reloaded from disk, so
    // replaying the new process's buffer as well would apply the same turn
    // twice (two writers, either order).
    const after =
      parsedAfter === -1
        ? hub.latestSeq
        : Number.isFinite(parsedAfter) && parsedAfter > 0
          ? Math.floor(parsedAfter)
          : 0

    // BUILD the whole first screen before writing it. Each piece used to be
    // awaited/computed inline, which made the order depend on which one yielded
    // — a plugin or a task appearing mid-loop could split the snapshot. All
    // frames are computed here, then written in one ordered run, and
    // `bootstrap: 'done'` marks the end for the client.
    // Read design trees through the module service, not the raw store: its
    // `read` repairs a verification left `running` by a dead process, which
    // would otherwise come back as still running on every reconnect. A disabled
    // module keeps its old files but no longer surfaces the tab.
    const designOn = feed.isModuleEnabled?.('design-tree') !== false
    const design = designOn
      ? feed.moduleApi<{ read: (sessionId?: string) => Promise<DesignTree | null> }>('design-tree')
      : undefined
    const stateFrames = await sessionStateFrames(
      deps.workspaceRoot,
      design?.read ? (sessionId: string) => design.read(sessionId) : undefined,
    )
    const taskFrames = (feed.moduleApi<TaskRegistry>('tasks')?.list() ?? []).map((task) => ({
      type: 'task_updated' as const,
      sessionId: task.sessionId,
      task,
    }))
    // Runs in flight, for EVERY conversation. The desktop keeps several chats
    // open and each one draws its own run indicator, but the stream only
    // reports changes: a client that re-subscribes (a transient socket error, a
    // webview reload) learns nothing about turns it was not looking at — they
    // read "paused" while the host is still working in them. The client's own
    // `/run-state` sync only repairs the conversation on screen, so the host
    // publishes the rest here. A parked run travels with its question attached,
    // or the dialog would have no options to offer.
    const liveRunFrames: AgentEvent[] = []
    for (const { sessionId, run } of (await feed.liveRuns?.()) ?? []) {
      liveRunFrames.push({
        type: 'state',
        state: 'run',
        sessionId,
        ...(run.requestId ? { requestId: run.requestId } : {}),
      })
      if (!run.hitl) continue
      liveRunFrames.push({
        type: 'hitl',
        id: run.hitl.id,
        prompt: run.hitl.prompt,
        ...(run.hitl.callId ? { callId: run.hitl.callId } : {}),
        ...(run.hitl.kind ? { kind: run.hitl.kind } : {}),
        ...(run.hitl.shell ? { shell: run.hitl.shell } : {}),
        ...(run.hitl.options?.length ? { options: run.hitl.options } : {}),
        ...(run.hitl.present ? { present: run.hitl.present } : {}),
        sessionId,
      })
    }
    // The usage frames describe the conversation THIS process holds active, not
    // "whatever the client has on screen". A fresh host has none: sending the
    // empty placeholder's numbers into the bootstrap let the desktop file them
    // under the conversation it had opened, so the meter showed another (empty)
    // chat's fill until that conversation ran a turn.
    const activeSid = feed.currentSessionId?.() ?? null
    const snap = feed.metrics?.()
    const stats = activeSid ? (feed.contextStats?.() ?? null) : null

    writeSse(res, {
      type: 'host',
      state: 'ready',
      instance: INSTANCE,
      // The client's new cursor, and whether the replay it asked for could be
      // complete. `gap: true` means events were dropped — refresh, don't guess.
      cursor: hub.latestSeq,
      oldest: hub.oldestSeq,
      bootstrap: 'start',
      ...(hub.hasGap(after) ? { gap: true } : {}),
    })
    if (snap) {
      // Config values are global; `ctxUsed` is not. Without an active
      // conversation the frame says nothing about any transcript.
      const metrics = activeSid ? snap : { ...snap, ctxUsed: undefined }
      writeSse(res, {
        type: 'metrics',
        ...(activeSid ? { sessionId: activeSid } : {}),
        metrics,
      })
    }
    if (stats) writeSse(res, { type: 'context_stats', sessionId: activeSid, ...stats })
    // Plans and goals outlive the socket: a restart empties the client's caches
    // while the model still holds its plan. Sent BEFORE subscribing, so any
    // replayed or live update that follows is the newer word on the subject.
    for (const frame of stateFrames) writeSse(res, frame)
    // Running tasks outlive a socket, not the process. A client that connects
    // while one is still going must see it now rather than at its next state
    // change — and a settled row is how it learns about work it never watched.
    for (const frame of taskFrames) writeSse(res, frame)
    // The run snapshot goes after the plans/goals and tasks it belongs to and
    // before `bootstrap: done`: anything published live from here on is newer.
    for (const frame of liveRunFrames) writeSse(res, frame)
    writeSse(res, { type: 'host', state: 'ready', instance: INSTANCE, bootstrap: 'done' })
    let off = (): void => {}
    off = hub.subscribe(after, (frame) => {
      try {
        writeFrame(res, frame)
      } catch {
        off()
        sseClients.delete(res)
      }
    })
    sseClients.add(res)
    req.on('close', () => {
      off()
      sseClients.delete(res)
    })
    return true
  }
  return false
}
