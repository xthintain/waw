/**
 * HTTP + SSE host for agent-desktop.
 *
 *   GET  /health
 *   GET  /events          (text/event-stream of AgentEvent)
 *   POST /run             { prompt }
 *   POST /queue           { text }
 *   POST /respond         { id, answer }
 *   POST /cancel
 *   POST /new-session
 *   POST /compact
 *   POST /reasoning       { effort }
 *   GET  /modules
 *   POST /modules         { id, enabled }
 *   GET  /tools
 *   GET  /plugins
 *   GET  /sessions
 *   POST /sessions/meta   { id, projectId?, title?, pinned?, archived? }
 *   GET  /projects
 *   POST /projects        MetaProject upsert
 *   POST /projects/delete { id }
 *   POST /meta/sync       rebuild session meta from JSONL headers
 *   POST /resume          { id }  — loads JSONL body (lazy)
 *   GET  /llm
 *   POST /llm             applyLlm patch
 *   POST /reconfigure     ConfigPatch
 *
 * Default listen: 127.0.0.1:5191 (WAW_TUI_HOST_PORT).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHostSession } from './session.js'
import type { Reasoning } from '../ui-state/model.js'
import { loadConfig, type ConfigPatch } from '../config/index.js'
import {
  deleteMetaProject,
  listMetaProjects,
  listMetaSessions,
  patchMetaSession,
  syncMetaSessionsFromJsonl,
  upsertMetaProject,
  type MetaProject,
} from '../local/meta-db.js'

const PORT = Number(process.env.WAW_TUI_HOST_PORT || 5191)
const HOST = process.env.WAW_TUI_HOST_BIND || '127.0.0.1'
const configDir = loadConfig().configDir

const session = createHostSession()
const sseClients = new Set<ServerResponse>()

session.subscribe((event) => {
  const payload = `data: ${JSON.stringify(event)}\n\n`
  for (const res of sseClients) {
    try {
      res.write(payload)
    } catch {
      sseClients.delete(res)
    }
  }
})

function cors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return {}
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  cors(res)
  const raw = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw),
  })
  res.end(raw)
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

  if (req.method === 'GET' && path === '/health') {
    sendJson(res, 200, { ok: true, ready: true })
    return
  }

  if (req.method === 'GET' && path === '/events') {
    cors(res)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
    res.write(`data: ${JSON.stringify({ type: 'host', state: 'ready' })}\n\n`)
    const snap = feed.metrics?.()
    if (snap) res.write(`data: ${JSON.stringify({ type: 'metrics', metrics: snap })}\n\n`)
    sseClients.add(res)
    req.on('close', () => sseClients.delete(res))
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
    const body = (await readJson(req)) as { id?: string }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    deleteMetaProject(configDir, body.id)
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
    const body = (await readJson(req)) as { prompt?: string }
    const prompt = (body.prompt ?? '').trim()
    if (!prompt) {
      sendJson(res, 400, { ok: false, message: 'prompt required' })
      return
    }
    feed.run(prompt)
    const id = feed.currentSessionId?.() ?? undefined
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}) })
    return
  }

  if (req.method === 'POST' && path === '/queue') {
    const body = (await readJson(req)) as { text?: string }
    feed.queue(body.text ?? '')
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/respond') {
    const body = (await readJson(req)) as { id?: string; answer?: string }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return
    }
    feed.respond(body.id, body.answer ?? '')
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/cancel') {
    feed.cancel()
    sendJson(res, 200, { ok: true })
    return
  }

  if (req.method === 'POST' && path === '/new-session') {
    const id = feed.newSession?.() ?? null
    sendJson(res, 200, { ok: true, id })
    return
  }

  if (req.method === 'POST' && path === '/compact') {
    const report = feed.compact?.() ?? null
    sendJson(res, 200, { ok: true, report })
    return
  }

  if (req.method === 'POST' && path === '/reasoning') {
    const body = (await readJson(req)) as { effort?: string }
    const effort = body.effort as Reasoning | undefined
    if (effort) feed.setReasoning?.(effort)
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
    const body = (await readJson(req)) as { id?: string }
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
    sendJson(res, 200, { ok: true, title: loaded.title, blocks: loaded.blocks })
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
      persist?: boolean
    }
    const result = feed.applyLlm?.(body) ?? { ok: false, reason: 'applyLlm unavailable' }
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
