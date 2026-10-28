/**
 * HTTP + SSE host for agent-desktop.
 *
 *   GET  /health
 *   GET  /events          (text/event-stream; `?after=<seq>` or Last-Event-ID replays)
 *   POST /run             { prompt, sessionId?, modelId?, provider?, reasoningEffort?, attachmentIds? }
 *   POST /attachments     raw bytes (`?filename=`; Content-Type declares the type)
 *   GET  /attachments     stored attachment index
 *   GET  /attachments/:id the stored bytes
 *   DELETE /attachments/:id
 *   POST /queue           { text, sessionId? }
 *   POST /respond         { id, answer, sessionId? }
 *   GET  /present/:hitlId/:itemId  gallery card preview (fenced, request-scoped)
 *   POST /cancel          { sessionId? }
 *   POST /new-session     { projectId?, title? } — allocates id + meta row
 *   POST /compact         { sessionId? }
 *   POST /reasoning       { effort, sessionId? }
 *   GET  /sessions/history  { id, limit?, before? } — backwards pagination
 *   GET  /workflow/templates     stored graphs
 *   POST /workflow/templates     { name, description?, prompt, resources? } — save
 *   GET  /workflow/runs          ?sessionId= (in-memory, newest first)
 *   POST /workflow/run           { templateId | prompt, sessionId?, resources? }
 *   POST /workflow/runs/cancel   { runId }
 *   GET  /modules
 *   POST /modules         { id, enabled }
 *   GET  /tools
 *   GET  /plugins
 *   GET  /plugin-files
 *   GET  /plugin-source/:name
 *   GET  /plugin-modules/:file   raw ESM (plugin + sibling helpers)
 *   POST /plugins/control   { name, op: enable|disable|reload }
 *   GET  /sessions
 *   POST /sessions/meta   { id, projectId?, title?, pinned?, archived? }
 *   POST /sessions/delete { id } — drop meta row + JSONL body
 *   GET  /projects
 *   POST /workspace       { location } — ssh://host/path, or empty to clear
 *   POST /remote/home     { host } — remote $HOME via waw-remote-agent RPC
 *   POST /remote/list-dir { host, path } — list remote dir via RPC
 *   POST /remote/agents/register  { agentId, token, workspace?, hostname? }
 *   GET  /remote/agents/poll      ?agentId=&token=&wait=  — long poll for RPC
 *   POST /remote/agents/reply     { agentId, token, responses[] }
 *   GET  /remote/agents           online agents (loopback UI)
 *   GET  /ssh/discover    scan ~/.ssh/config + private keys; upsert hosts into meta.sqlite
 *   GET  /ssh/settings    profile + passphrase + known hosts from meta.sqlite
 *   POST /ssh/settings    { profile?, passphrase? } — auto-persist from desktop
 *   POST /ssh/passphrase  push unlock secret to bridge (+ persist)
 *   POST /projects        MetaProject upsert
 *   POST /projects/delete { id, deleteSessions?: boolean }
 *   POST /meta/sync       rebuild session meta from JSONL headers
 *   POST /resume          { id, continue?, modelId?, reasoningEffort? } — loads JSONL body (lazy);
 *                         `continue: true` also continues the stopped turn
 *   POST /regenerate      { sessionId?, modelId?, reasoningEffort? } — re-run the last user turn
 *   GET  /llm
 *   POST /llm             applyLlm patch
 *   POST /llm/probe-models  { baseUrl, apiKey?, wireFormat?, authStrategy? }
 *   POST /reconfigure     ConfigPatch
 *
 * Default listen: 127.0.0.1:5191 (WAW_TUI_HOST_PORT).
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHostSession } from './session.js'
import { EventHub, type HostFrame } from './event-hub.js'
import { BodyTooLargeError, cors, readBody, readJson, sendJson } from './http-io.js'
import { handleRemoteRoutes } from './remote-routes.js'
import { handleWorkflowRoutes, type WorkflowModuleApi } from './workflow-routes.js'
import type { RemoteAgentHub } from '../remote/hub.js'
import type { Reasoning } from '../ui-state/model.js'
import { probeRemoteModels, type LlmAuthStrategy, type LlmWireFormat } from '@waw/llm-compat'
import { loadConfig, repairPersistedProviders, type ConfigPatch } from '../config/index.js'
import { parseRemoteLocation, setActiveWorkspace } from '../agent/remote-binding.js'
import { discoverLocalSsh } from './ssh-discover.js'

type RemoteBridge = {
  remoteHomeDir: (host: string) => Promise<string>
  listRemoteDirectory: (
    host: string,
    path: string,
  ) => Promise<Array<{ name: string; path: string; isDir: boolean }>>
  warmRemoteAgent?: (target: { sshHost: string; root: string }) => void
  setSshPassphrase?: (value: string) => void
}

let remoteBridgePromise: Promise<RemoteBridge> | null = null

function loadRemoteBridge(): Promise<RemoteBridge> {
  if (!remoteBridgePromise) {
    const here = dirname(fileURLToPath(import.meta.url))
    const bridge = resolve(here, '../../../desktop/agent-desktop/src/plugins/remote-bridge.mjs')
    if (!existsSync(bridge)) {
      remoteBridgePromise = Promise.reject(new Error(`remote-bridge missing: ${bridge}`))
    } else {
      remoteBridgePromise = import(pathToFileURL(bridge).href) as Promise<RemoteBridge>
    }
  }
  return remoteBridgePromise
}

/** Restore passphrase from meta.sqlite into the bridge after host (re)start. */
async function hydrateBridgePassphrase(): Promise<void> {
  try {
    const row = getSshProfile(configDir)
    if (!row?.passphrase) return
    const bridge = await loadRemoteBridge()
    bridge.setSshPassphrase?.(row.passphrase)
  } catch {
    /* bridge optional at boot */
  }
}
import { deleteSessionFile, loadSession, pageBlocks } from '../local/history.js'
import {
  ATTACHMENT_POLICY,
  AttachmentError,
  deleteAttachment,
  isAttachmentId,
  listAttachments,
  loadAttachment,
  saveAttachment,
} from '../local/attachments.js'
import {
  deleteMetaProject,
  deleteMetaSession,
  getSshProfile,
  listMetaProjects,
  listMetaSessions,
  listSshHosts,
  markSshHostVerified,
  patchMetaSession,
  syncMetaSessionsFromJsonl,
  upsertMetaProject,
  upsertMetaSession,
  upsertSshHosts,
  upsertSshProfile,
  type MetaProject,
} from '../local/meta-db.js'

const PORT = Number(process.env.WAW_TUI_HOST_PORT || 5191)
const HOST = process.env.WAW_TUI_HOST_BIND || '127.0.0.1'
// Before the first loadConfig: drop ccs-claude aliases stored on a non-Anthropic
// row so the next request cannot select that 404 combo. No-op when nothing changed.
repairPersistedProviders()
const configDir = loadConfig().configDir
/** Identifies this process. A desktop event stream from an older process will not match. */
const INSTANCE = `${process.pid}-${Date.now()}`

const session = createHostSession()
const sseClients = new Set<ServerResponse>()
/**
 * Sequence numbers + replay + delta coalescing. The desktop reconnects with
 * `?after=<last seq>` (or the standard `Last-Event-ID` header) and gets the turn
 * it missed instead of starting from "now".
 */
const hub = new EventHub()

function writeSse(res: ServerResponse, event: unknown, seq?: number): void {
  res.write(`${seq === undefined ? '' : `id: ${seq}\n`}data: ${JSON.stringify(event)}\n\n`)
}

function writeFrame(res: ServerResponse, frame: HostFrame): void {
  writeSse(res, frame.event, frame.seq)
}

/** A ping is liveness, not conversation state: it is not buffered or replayed. */
function broadcastPing(event: unknown): void {
  for (const res of sseClients) {
    try {
      writeSse(res, event)
    } catch {
      sseClients.delete(res)
    }
  }
}

session.subscribe((event) => {
  hub.publish(event)
})

const pingTimer = setInterval(() => {
  broadcastPing({ type: 'host', state: 'ready', instance: INSTANCE })
}, 4_000)
pingTimer.unref()

/** Attachment bytes for a download; the name is only a hint for the client. */
function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

/** A request from this machine: the only peer the control plane admits untokened. */
function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`)
  const path = url.pathname.replace(/\/+$/, '') || '/'

  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204)
    res.end()
    return
  }

  await session.ready
  const feed = session.feed

  // ---- remote agent control plane ---------------------------------------
  // The hub belongs to the bundled `remote` module; switching it off removes
  // the routes' backing and the endpoint answers 503 rather than pretending.
  if (
    await handleRemoteRoutes(req, res, url, {
      hub: () => feed.moduleApi<{ hub: RemoteAgentHub }>('remote')?.hub,
      hubToken: process.env.WAW_TUI_REMOTE_HUB_TOKEN ?? '',
      loopback: isLoopback(req),
    })
  ) {
    return
  }

  // ---- workflow panel ---------------------------------------------------
  // Templates and runs belong to the bundled `workflow` module. With it off the
  // routes answer 503, because disabling it has already cancelled the runs.
  if (
    await handleWorkflowRoutes(req, res, url, {
      api: () => feed.moduleApi<WorkflowModuleApi>('workflow'),
      currentSessionId: () => feed.currentSessionId?.() ?? undefined,
    })
  ) {
    return
  }

  if (req.method === 'GET' && path === '/health') {
    sendJson(res, 200, { ok: true, ready: true, instance: INSTANCE }, { Connection: 'close' })
    return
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
        return
      }
      sendJson(res, 400, { ok: false, message: 'upload failed' })
      return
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
        return
      }
      throw err
    }
    return
  }

  if (req.method === 'GET' && path === '/attachments') {
    sendJson(res, 200, { ok: true, attachments: await listAttachments(configDir) })
    return
  }

  if (path.startsWith('/attachments/')) {
    const id = decodeURIComponent(path.slice('/attachments/'.length))
    if (!isAttachmentId(id)) {
      sendJson(res, 400, { ok: false, message: 'bad attachment id' })
      return
    }
    if (req.method === 'DELETE') {
      await deleteAttachment(configDir, id)
      sendJson(res, 200, { ok: true })
      return
    }
    if (req.method === 'GET') {
      const found = await loadAttachment(configDir, id)
      if (!found) {
        sendJson(res, 404, { ok: false, message: 'attachment not found' })
        return
      }
      const bytes = await readFile(found.path).catch(() => null)
      if (!bytes) {
        sendJson(res, 404, { ok: false, message: 'attachment not found' })
        return
      }
      cors(res)
      res.writeHead(200, {
        'Content-Type': found.contentType,
        'Content-Length': bytes.length,
        'Content-Disposition': contentDisposition(found.filename),
        'Cache-Control': 'private, max-age=86400, immutable',
      })
      res.end(bytes)
      return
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
      return
    }
    const hitlId = decodeURIComponent(rest.slice(0, slash))
    const itemId = decodeURIComponent(rest.slice(slash + 1))
    const asset = feed.presentAsset(hitlId, itemId)
    const bytes = asset ? await readFile(asset.path).catch(() => null) : null
    if (!asset || !bytes) {
      sendJson(res, 404, { ok: false, message: 'present asset not found' })
      return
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
    return
  }

  if (req.method === 'GET' && path === '/events') {
    cors(res)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    // `?after=` is the explicit form; `Last-Event-ID` is what an EventSource
    // sends on its own after a reconnect, so honour both.
    const rawAfter = url.searchParams.get('after') ?? req.headers['last-event-id']
    const parsedAfter = Number(Array.isArray(rawAfter) ? rawAfter[0] : rawAfter)
    const after = Number.isFinite(parsedAfter) && parsedAfter > 0 ? Math.floor(parsedAfter) : 0
    writeSse(res, {
      type: 'host',
      state: 'ready',
      instance: INSTANCE,
      // The client's new cursor, and whether the replay it asked for could be
      // complete. `gap: true` means events were dropped — refresh, don't guess.
      cursor: hub.latestSeq,
      oldest: hub.oldestSeq,
      ...(hub.hasGap(after) ? { gap: true } : {}),
    })
    const snap = feed.metrics?.()
    if (snap) writeSse(res, { type: 'metrics', metrics: snap })
    const stats = feed.contextStats?.()
    if (stats) writeSse(res, { type: 'context_stats', ...stats })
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
    return
  }

  if (req.method === 'GET' && path === '/modules') {
    sendJson(
      res,
      200,
      feed.modulesView?.() ?? { via: 'fallback', reason: '', modules: [], groups: [] },
    )
    return
  }

  if (req.method === 'GET' && path === '/tools') {
    sendJson(res, 200, { tools: feed.toolInventory?.() ?? [] })
    return
  }

  if (req.method === 'GET' && path === '/plugins') {
    sendJson(res, 200, { servers: feed.pluginServers?.() ?? [] })
    return
  }

  if (req.method === 'GET' && path === '/plugin-files') {
    sendJson(res, 200, { files: session.pluginFiles() })
    return
  }

  if (req.method === 'GET' && path.startsWith('/plugin-source/')) {
    const name = decodeURIComponent(path.slice('/plugin-source/'.length)).trim()
    if (!name) {
      sendJson(res, 400, { ok: false, reason: 'name required' })
      return
    }
    const result = session.pluginSource(name)
    sendJson(res, result.ok ? 200 : 404, result)
    return
  }

  if (req.method === 'GET' && path.startsWith('/plugin-modules/')) {
    const file = decodeURIComponent(path.slice('/plugin-modules/'.length)).trim()
    if (!file) {
      sendJson(res, 400, { ok: false, reason: 'file required' })
      return
    }
    const result = session.pluginModule(file)
    if (!result.ok) {
      sendJson(res, 404, result)
      return
    }
    cors(res)
    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(result.body),
    })
    res.end(result.body)
    return
  }

  if (req.method === 'POST' && path === '/plugins/control') {
    const body = (await readJson(req)) as { name?: string; op?: string }
    const name = (body.name ?? '').trim()
    const op = (body.op ?? '').trim()
    if (!name || !['enable', 'disable', 'reload'].includes(op)) {
      sendJson(res, 400, { ok: false, reason: 'name and op (enable|disable|reload) required' })
      return
    }
    const result =
      op === 'reload'
        ? await session.reloadPlugin(name)
        : await session.setPluginEnabled(name, op === 'enable')
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }

  if (req.method === 'GET' && path === '/sessions') {
    // Metadata only (SQLite). Bodies stay in JSONL until POST /resume.
    try {
      let sessions = listMetaSessions(configDir)
      if (sessions.length === 0) {
        await syncMetaSessionsFromJsonl(configDir)
        sessions = listMetaSessions(configDir)
      }
      sendJson(res, 200, { sessions })
    } catch {
      const sessions = (await feed.sessions?.()) ?? []
      sendJson(res, 200, { sessions })
    }
    return
  }

  if (req.method === 'GET' && path === '/projects') {
    sendJson(res, 200, { projects: listMetaProjects(configDir) })
    return
  }

  if (req.method === 'POST' && path === '/workspace') {
    const body = (await readJson(req)) as { location?: string | null }
    const location = typeof body.location === 'string' ? body.location.trim() : ''
    if (!location) {
      setActiveWorkspace(null)
      sendJson(res, 200, { ok: true, workspace: null })
      return
    }
    const workspace = parseRemoteLocation(location)
    if (!workspace) {
      sendJson(res, 400, {
        ok: false,
        message: '远程工作区须为 ssh://主机别名/绝对路径',
      })
      return
    }
    setActiveWorkspace(workspace)
    // Comfort: pre-open the RPC pipe so the first tool call skips cold SSH.
    void loadRemoteBridge()
      .then((bridge) => {
        bridge.warmRemoteAgent?.(workspace)
      })
      .catch(() => undefined)
    sendJson(res, 200, { ok: true, workspace })
    return
  }

  if (req.method === 'GET' && path === '/ssh/discover') {
    try {
      const scanned = discoverLocalSsh()
      // Persist every Host from ~/.ssh/config so desktop can recall them offline.
      const stored = upsertSshHosts(
        configDir,
        scanned.hosts.map((h) => ({
          alias: h.alias,
          hostName: h.hostName,
          user: h.user,
          port: h.port,
          identityFile: h.identityFile,
        })),
      )
      const verified = new Map(stored.map((h) => [h.alias, h.verified]))
      const hosts = scanned.hosts.map((h) => ({
        ...h,
        verified: verified.get(h.alias) === true,
      }))
      void hydrateBridgePassphrase()
      sendJson(res, 200, { ok: true, ...scanned, hosts, knownHosts: stored })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        hosts: [],
        keys: [],
        warnings: [],
      })
    }
    return
  }

  if (req.method === 'GET' && path === '/ssh/settings') {
    try {
      const row = getSshProfile(configDir)
      void hydrateBridgePassphrase()
      sendJson(res, 200, {
        ok: true,
        profile: row?.profile ?? null,
        passphrase: row?.passphrase ?? '',
        updatedAt: row?.updatedAt ?? 0,
        hosts: listSshHosts(configDir),
      })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  if (req.method === 'POST' && path === '/ssh/settings') {
    const body = (await readJson(req)) as {
      profile?: Record<string, unknown>
      passphrase?: string
    }
    try {
      const row = upsertSshProfile(configDir, {
        profile: body.profile,
        passphrase: body.passphrase,
      })
      const bridge = await loadRemoteBridge()
      bridge.setSshPassphrase?.(row.passphrase)
      sendJson(res, 200, {
        ok: true,
        profile: row.profile,
        updatedAt: row.updatedAt,
        hosts: listSshHosts(configDir),
      })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  // Push unlock secret to bridge and always persist (desktop auto-saves).
  if (req.method === 'POST' && path === '/ssh/passphrase') {
    const body = (await readJson(req)) as { passphrase?: string }
    const value = typeof body.passphrase === 'string' ? body.passphrase : ''
    try {
      upsertSshProfile(configDir, { passphrase: value })
      const bridge = await loadRemoteBridge()
      bridge.setSshPassphrase?.(value)
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  if (req.method === 'POST' && path === '/remote/home') {
    const body = (await readJson(req)) as { host?: string; passphrase?: string }
    const host = typeof body.host === 'string' ? body.host.trim() : ''
    if (!host) {
      sendJson(res, 400, { ok: false, message: 'host required' })
      return
    }
    try {
      const bridge = await loadRemoteBridge()
      if (typeof body.passphrase === 'string') {
        upsertSshProfile(configDir, { passphrase: body.passphrase })
        bridge.setSshPassphrase?.(body.passphrase)
      }
      const home = await bridge.remoteHomeDir(host)
      markSshHostVerified(configDir, host)
      sendJson(res, 200, { ok: true, home })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  if (req.method === 'POST' && path === '/remote/list-dir') {
    const body = (await readJson(req)) as { host?: string; path?: string; passphrase?: string }
    const host = typeof body.host === 'string' ? body.host.trim() : ''
    const dir = typeof body.path === 'string' ? body.path.trim() : '/'
    if (!host) {
      sendJson(res, 400, { ok: false, message: 'host required' })
      return
    }
    try {
      const bridge = await loadRemoteBridge()
      if (typeof body.passphrase === 'string') {
        upsertSshProfile(configDir, { passphrase: body.passphrase })
        bridge.setSshPassphrase?.(body.passphrase)
      }
      const entries = await bridge.listRemoteDirectory(host, dir)
      markSshHostVerified(configDir, host)
      sendJson(res, 200, { ok: true, entries })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  if (req.method === 'POST' && path === '/projects') {
    const body = (await readJson(req)) as Partial<MetaProject>
    if (!body.id || !body.name) {
      sendJson(res, 400, { ok: false, message: 'id and name required' })
      return
    }
    const project: MetaProject = {
      id: body.id,
      name: body.name,
      kind: body.kind === 'remote' ? 'remote' : 'local',
      location: body.location ?? '',
      pinned: Boolean(body.pinned),
      archived: Boolean(body.archived),
      createdAt: body.createdAt ?? Date.now(),
    }
    upsertMetaProject(configDir, project)
    sendJson(res, 200, { ok: true, project })
    return
  }

  if (req.method === 'POST' && path === '/projects/delete') {
    const body = (await readJson(req)) as { id?: string; deleteSessions?: boolean }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    if (body.deleteSessions) {
      const doomed = listMetaSessions(configDir).filter((s) => s.projectId === body.id)
      for (const s of doomed) {
        deleteMetaSession(configDir, s.id)
        try {
          await deleteSessionFile(configDir, s.id)
        } catch {
          /* best-effort JSONL removal */
        }
      }
    }
    deleteMetaProject(configDir, body.id)
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/sessions/delete') {
    const body = (await readJson(req)) as { id?: string }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    deleteMetaSession(configDir, body.id)
    try {
      await deleteSessionFile(configDir, body.id)
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
      return
    }
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/sessions/meta') {
    const body = (await readJson(req)) as {
      id?: string
      projectId?: string
      title?: string
      pinned?: boolean
      archived?: boolean
      avgTokPerSec?: number | null
    }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    const next = patchMetaSession(configDir, body.id, {
      projectId: body.projectId,
      title: body.title,
      pinned: body.pinned,
      archived: body.archived,
      avgTokPerSec: body.avgTokPerSec,
    })
    if (!next) {
      sendJson(res, 404, { ok: false, message: `unknown session: ${body.id}` })
      return
    }
    sendJson(res, 200, { ok: true, session: next })
    return
  }

  if (req.method === 'POST' && path === '/meta/sync') {
    const count = await syncMetaSessionsFromJsonl(configDir)
    sendJson(res, 200, { ok: true, count, projects: listMetaProjects(configDir).length })
    return
  }

  if (req.method === 'GET' && path === '/llm') {
    sendJson(
      res,
      200,
      feed.llmSnapshot?.() ?? {
        model: '',
        reasoning: 'off',
        ctxCap: 0,
        activeProvider: null,
        providers: [],
      },
    )
    return
  }

  if (req.method === 'POST' && path === '/run') {
    const body = (await readJson(req)) as {
      prompt?: string
      sessionId?: string
      modelId?: string
      model?: string
      provider?: string
      reasoningEffort?: string
      attachmentIds?: unknown
    }
    const prompt = (body.prompt ?? '').trim()
    if (!prompt) {
      sendJson(res, 400, { ok: false, message: 'prompt required' })
      return
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : []
    // A run for a conversation this process has never opened continues what is
    // on disk. An already-open one is left alone: reloading would replace the
    // history (including a turn in flight) with the older file.
    if (sessionId && !(feed.hasSession?.(sessionId) ?? false)) {
      await feed.session?.(sessionId)
    }
    feed.run(prompt, {
      ...(sessionId ? { sessionId } : {}),
      ...(body.modelId ? { modelId: body.modelId } : {}),
      ...(body.model ? { model: body.model } : {}),
      ...(body.provider ? { provider: body.provider } : {}),
      ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort as Reasoning } : {}),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    })
    const id = sessionId || (feed.currentSessionId?.() ?? undefined)
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}) })
    return
  }

  if (req.method === 'POST' && path === '/queue') {
    const body = (await readJson(req)) as { text?: string; sessionId?: string }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    feed.queue(body.text ?? '', sessionId)
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/respond') {
    const body = (await readJson(req)) as { id?: string; answer?: string; sessionId?: string }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    feed.respond(body.id, body.answer ?? '', sessionId)
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/cancel') {
    const body = (await readJson(req)) as { sessionId?: string }
    feed.cancel(typeof body.sessionId === 'string' ? body.sessionId : undefined)
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/new-session') {
    const body = (await readJson(req)) as { projectId?: string; title?: string }
    const id = feed.newSession?.() ?? null
    if (id) {
      const now = Date.now()
      upsertMetaSession(
        configDir,
        {
          id,
          title: typeof body.title === 'string' && body.title ? body.title : '新会话',
          createdAt: now,
          updatedAt: now,
          workspaceRoot: '',
        },
        {
          projectId:
            typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined,
        },
      )
    }
    sendJson(res, 200, { ok: true, id })
    return
  }

  if (req.method === 'POST' && path === '/compact') {
    const body = (await readJson(req)) as { sessionId?: string }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    const result = feed.compactOutcome
      ? await feed.compactOutcome(sessionId)
      : { ok: true, note: '', report: feed.compact?.(sessionId) ?? null }
    sendJson(res, 200, result)
    return
  }

  if (req.method === 'POST' && path === '/reasoning') {
    const body = (await readJson(req)) as { effort?: string; sessionId?: string }
    const effort = body.effort as Reasoning | undefined
    if (effort) {
      feed.setReasoning?.(effort, typeof body.sessionId === 'string' ? body.sessionId : undefined)
    }
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/modules') {
    const body = (await readJson(req)) as { id?: string; enabled?: boolean }
    if (!body.id || typeof body.enabled !== 'boolean') {
      sendJson(res, 400, { ok: false, message: 'id and enabled required' })
      return
    }
    const result = feed.setModuleEnabled?.(body.id, body.enabled)
    sendJson(res, 200, { ok: true, result })
    return
  }

  if (req.method === 'POST' && path === '/resume') {
    const body = (await readJson(req)) as {
      id?: string
      continue?: boolean
      modelId?: string
      reasoningEffort?: string
    }
    const id = (body.id ?? '').trim()
    if (!id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    const loaded = (await feed.session?.(id)) ?? null
    if (!loaded) {
      sendJson(res, 404, { ok: false, message: `unknown session: ${id}` })
      return
    }
    // `continue` is the web agent's `resume`: open the conversation AND finish
    // the turn that stopped. Opening alone stays the default so the sidebar can
    // peek at a session without starting a run.
    const continued = body.continue === true ? ((await feed.resume?.(id)) ?? 'nothing') : undefined
    sendJson(res, 200, {
      ok: true,
      title: loaded.title,
      blocks: loaded.blocks,
      ...(loaded.contextStats ? { contextStats: loaded.contextStats } : {}),
      ...(continued ? { continued } : {}),
    })
    return
  }

  if (req.method === 'POST' && path === '/regenerate') {
    const body = (await readJson(req)) as {
      sessionId?: string
      modelId?: string
      reasoningEffort?: string
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined
    const outcome =
      (await feed.regenerate?.(sessionId, {
        ...(sessionId ? { sessionId } : {}),
        ...(body.modelId ? { modelId: body.modelId } : {}),
        ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort as Reasoning } : {}),
      })) ?? 'nothing'
    if (outcome === 'nothing') {
      sendJson(res, 409, { ok: false, message: 'no user turn to regenerate' })
      return
    }
    const id = sessionId ?? feed.currentSessionId?.() ?? undefined
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}) })
    return
  }

  if (req.method === 'GET' && path === '/sessions/history') {
    // Backwards pagination over a stored transcript. `/resume` still returns the
    // whole thing (the desktop wants the tail on open); this is how a long
    // conversation reaches further back without re-reading the file per page.
    const id = (url.searchParams.get('id') ?? '').trim()
    if (!id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    const rawLimit = Number(url.searchParams.get('limit') ?? '')
    const rawBefore = Number(url.searchParams.get('before') ?? '')
    try {
      const file = await loadSession(configDir, id)
      if (!file) {
        sendJson(res, 404, { ok: false, message: `unknown session: ${id}` })
        return
      }
      const page = pageBlocks(
        file.blocks,
        Number.isFinite(rawLimit) ? rawLimit : 100,
        Number.isFinite(rawBefore) ? rawBefore : undefined,
      )
      sendJson(res, 200, { ok: true, id, ...page })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  if (req.method === 'POST' && path === '/llm/probe-models') {
    const body = (await readJson(req)) as {
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      authStrategy?: string
    }
    const baseUrl = (body.baseUrl ?? '').trim()
    let parsed: URL
    try {
      parsed = new URL(baseUrl)
    } catch {
      sendJson(res, 400, { ok: false, error: 'Base URL 无效' })
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      sendJson(res, 400, { ok: false, error: '只支持 http 或 https' })
      return
    }
    const authStrategy = (body.authStrategy as LlmAuthStrategy | undefined) ?? 'bearer'
    const wireFormat = (body.wireFormat as LlmWireFormat | undefined) ?? 'openai_chat'
    let result = await probeRemoteModels({
      baseUrl,
      apiKey: body.apiKey,
      wireFormat,
      authStrategy,
    })
    // cc-switch :15721 answers GET /v1/models with {"models":[]} unless the
    // request carries anthropic-version + x-api-key. Retry the other header
    // style when a key was given and the first list is empty.
    if (result.ok && result.models.length === 0 && (body.apiKey ?? '').trim()) {
      const alternate: LlmAuthStrategy = authStrategy === 'anthropic' ? 'bearer' : 'anthropic'
      const second = await probeRemoteModels({
        baseUrl,
        apiKey: body.apiKey,
        wireFormat,
        authStrategy: alternate,
      })
      if (second.ok && second.models.length > 0) result = second
    }
    sendJson(res, 200, result)
    return
  }

  if (req.method === 'POST' && path === '/llm') {
    const body = (await readJson(req)) as {
      model?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      provider?: string
      contextTokens?: number
      compactThreshold?: number
      persist?: boolean
    }
    const result = feed.applyLlm?.(body) ?? { ok: false, reason: 'applyLlm unavailable' }
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }

  if (req.method === 'GET' && path === '/permissions') {
    sendJson(res, 200, { ok: true, ...session.permissions() })
    return
  }

  if (req.method === 'POST' && path === '/permissions') {
    const body = (await readJson(req)) as {
      shellBlacklist?: unknown
      toolBlacklist?: unknown
    }
    const asList = (value: unknown): string[] | undefined =>
      Array.isArray(value) ? value.map((item) => String(item)) : undefined
    const result = session.setPermissions({
      shellBlacklist: asList(body.shellBlacklist),
      toolBlacklist: asList(body.toolBlacklist),
    })
    sendJson(res, result.ok ? 200 : 400, result)
    return
  }

  if (req.method === 'POST' && path === '/reconfigure') {
    const body = (await readJson(req)) as ConfigPatch
    const result = feed.reconfigure?.(body) ?? {
      applied: [],
      nextRun: [],
      saveError: 'unavailable',
    }
    sendJson(res, result.saveError ? 400 : 200, { ok: !result.saveError, ...result })
    return
  }

  sendJson(res, 404, { ok: false, message: `not found: ${path}` })
}

const server = createServer((req, res) => {
  void handle(req, res).catch((err) => {
    sendJson(res, 500, {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    })
  })
})

void session.ready.then(async () => {
  try {
    const n = await syncMetaSessionsFromJsonl(configDir)
    process.stderr.write(`[tui-host] meta cache synced ${n} session(s) (bodies stay in JSONL)\n`)
  } catch (err) {
    process.stderr.write(
      `[tui-host] meta sync skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }
  server.listen(PORT, HOST, () => {
    void hydrateBridgePassphrase()
    process.stderr.write(`[tui-host] listening http://${HOST}:${PORT}\n`)
  })
})

const shutdown = () => {
  void session.dispose().finally(() => {
    server.close(() => process.exit(0))
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
