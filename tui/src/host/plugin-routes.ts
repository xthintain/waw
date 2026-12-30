import { type IncomingMessage, type ServerResponse } from 'node:http'

import {
  BodyTooLargeError,
  cors,
  hasControlCharacters,
  readJson,
  readJsonObject,
  sendJson,
} from './http-io.js'

import type { HostDeps } from './host-deps.js'
import { PLUGIN_API_CONTRACT } from '../plugin/api.js'
import {
  PLUGIN_LOG_LEVELS,
  PLUGIN_LOG_SIDES,
  PLUGIN_LOG_STAGES,
  type PluginLogFilter,
  type PluginLogInput,
  type PluginLogLevel,
  type PluginLogSide,
  type PluginLogStage,
} from '../plugin/plugin-log.js'

/** A server id a client may name: no path separators, no spaces, no surprises. */
const SERVER_ID = /^[A-Za-z0-9._:-]{1,64}$/
const PLUGIN_LOG_BODY_LIMIT = 64 * 1024
const PLUGIN_LOG_MAX_BATCH = 50
const PLUGIN_LOG_DEFAULT_LIMIT = 500

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function parsePluginLogInput(
  raw: unknown,
): { ok: true; entry: PluginLogInput } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'log entry must be a JSON object' }
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.message !== 'string' || obj.message.trim().length === 0) {
    return { ok: false, reason: 'message must be a non-empty string' }
  }
  let side: PluginLogSide = 'ui'
  if (obj.side !== undefined) {
    if (!isOneOf(PLUGIN_LOG_SIDES, obj.side)) {
      return { ok: false, reason: `side must be one of ${PLUGIN_LOG_SIDES.join('|')}` }
    }
    side = obj.side
  }
  let level: PluginLogLevel = 'info'
  if (obj.level !== undefined) {
    if (!isOneOf(PLUGIN_LOG_LEVELS, obj.level)) {
      return { ok: false, reason: `level must be one of ${PLUGIN_LOG_LEVELS.join('|')}` }
    }
    level = obj.level
  }
  let stage: PluginLogStage = 'runtime'
  if (obj.stage !== undefined) {
    if (!isOneOf(PLUGIN_LOG_STAGES, obj.stage)) {
      return { ok: false, reason: `stage must be one of ${PLUGIN_LOG_STAGES.join('|')}` }
    }
    stage = obj.stage
  }
  if (obj.plugin !== undefined && typeof obj.plugin !== 'string') {
    return { ok: false, reason: 'plugin must be a string' }
  }
  if (obj.detail !== undefined && typeof obj.detail !== 'string') {
    return { ok: false, reason: 'detail must be a string' }
  }
  if (
    obj.durationMs !== undefined &&
    (typeof obj.durationMs !== 'number' || !Number.isFinite(obj.durationMs) || obj.durationMs < 0)
  ) {
    return { ok: false, reason: 'durationMs must be a non-negative number' }
  }
  if (obj.id !== undefined && typeof obj.id !== 'string') {
    return { ok: false, reason: 'id must be a string' }
  }
  if (obj.ts !== undefined && typeof obj.ts !== 'number' && typeof obj.ts !== 'string') {
    return { ok: false, reason: 'ts must be a number or string' }
  }
  const entry: PluginLogInput = {
    side,
    level,
    stage,
    message: obj.message,
    ...(typeof obj.plugin === 'string' ? { plugin: obj.plugin } : {}),
    ...(typeof obj.detail === 'string' ? { detail: obj.detail } : {}),
    ...(typeof obj.durationMs === 'number' ? { durationMs: obj.durationMs } : {}),
    ...(typeof obj.id === 'string' ? { id: obj.id } : {}),
    ...(typeof obj.ts === 'number' || typeof obj.ts === 'string' ? { ts: obj.ts } : {}),
  }
  return { ok: true, entry }
}

export async function handlePluginRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
  opts: { loopback?: boolean } = {},
): Promise<boolean> {
  const { session } = deps
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const feed = session.feed
  if (req.method === 'GET' && path === '/modules') {
    sendJson(
      res,
      200,
      feed.modulesView?.() ?? { via: 'fallback', reason: '', modules: [], groups: [] },
    )
    return true
  }

  if (req.method === 'GET' && path === '/tools') {
    sendJson(res, 200, { tools: feed.toolInventory?.() ?? [] })
    return true
  }

  if (req.method === 'GET' && path === '/plugins') {
    sendJson(res, 200, { servers: feed.pluginServers?.() ?? [] })
    return true
  }

  if (req.method === 'GET' && path === '/plugin-files') {
    const start = Date.now()
    const files = session.pluginFiles()
    // `contract` lets the webview refuse files from a host built against a
    // different plugin API instead of evaluating them against the wrong one.
    session.appendPluginLog?.({
      side: 'host',
      level: 'info',
      stage: 'fetch',
      message: `GET /plugin-files -> 200 (${files.length} files, contract=${PLUGIN_API_CONTRACT})`,
      detail: JSON.stringify({
        status: 200,
        contract: PLUGIN_API_CONTRACT,
        count: files.length,
        names: files.map((f) => f.name),
      }),
      durationMs: Date.now() - start,
    })
    sendJson(res, 200, { files, contract: PLUGIN_API_CONTRACT })
    return true
  }

  if (req.method === 'GET' && path.startsWith('/plugin-source/')) {
    const name = decodeURIComponent(path.slice('/plugin-source/'.length)).trim()
    if (!name) {
      sendJson(res, 400, { ok: false, reason: 'name required' })
      return true
    }
    const result = session.pluginSource(name)
    sendJson(res, result.ok ? 200 : 404, result)
    return true
  }

  if (req.method === 'GET' && path.startsWith('/plugin-modules/')) {
    const start = Date.now()
    const file = decodeURIComponent(path.slice('/plugin-modules/'.length)).trim()
    if (!file) {
      session.appendPluginLog?.({
        side: 'host',
        level: 'warn',
        stage: 'fetch',
        message: 'GET /plugin-modules/ -> 400 (file required)',
        detail: JSON.stringify({ status: 400 }),
        durationMs: Date.now() - start,
      })
      sendJson(res, 400, { ok: false, reason: 'file required' })
      return true
    }
    const result = session.pluginModule(file)
    if (!result.ok) {
      session.appendPluginLog?.({
        side: 'host',
        level: 'warn',
        stage: 'fetch',
        message: `GET /plugin-modules/${file} -> 404 (${result.reason})`,
        detail: JSON.stringify({ status: 404, file, reason: result.reason }),
        durationMs: Date.now() - start,
      })
      sendJson(res, 404, result)
      return true
    }
    const bytes = Buffer.byteLength(result.body)
    session.appendPluginLog?.({
      side: 'host',
      level: 'info',
      stage: 'fetch',
      message: `GET /plugin-modules/${file} -> 200 (${bytes} bytes)`,
      detail: JSON.stringify({ status: 200, file, contentType: result.contentType, bytes }),
      durationMs: Date.now() - start,
    })
    cors(res)
    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Cache-Control': 'no-store',
      'Content-Length': bytes,
    })
    res.end(result.body)
    return true
  }

  if (req.method === 'GET' && path === '/plugin-logs') {
    if (!session.pluginLogs) {
      sendJson(res, 503, { ok: false, reason: 'plugin logs unavailable' })
      return true
    }
    const filter: PluginLogFilter = {}
    const side = url.searchParams.get('side')
    if (isOneOf(PLUGIN_LOG_SIDES, side)) filter.side = side
    const level = url.searchParams.get('level')
    if (isOneOf(PLUGIN_LOG_LEVELS, level)) filter.level = level
    const stage = url.searchParams.get('stage')
    if (isOneOf(PLUGIN_LOG_STAGES, stage)) filter.stage = stage
    const plugin = url.searchParams.get('plugin')?.trim()
    if (plugin) filter.plugin = plugin
    const rawLimit = Number(url.searchParams.get('limit') ?? '')
    filter.limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(PLUGIN_LOG_DEFAULT_LIMIT, Math.max(1, Math.floor(rawLimit)))
        : PLUGIN_LOG_DEFAULT_LIMIT
    const logs = session.pluginLogs(filter)
    sendJson(res, 200, { ok: true, logs, total: logs.length })
    return true
  }

  if (req.method === 'POST' && path === '/plugin-logs') {
    if (!session.appendPluginLog) {
      sendJson(res, 503, { ok: false, reason: 'plugin logs unavailable' })
      return true
    }
    let body: Record<string, unknown> | undefined
    try {
      body = await readJsonObject(req, PLUGIN_LOG_BODY_LIMIT)
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { ok: false, reason: err.message })
        return true
      }
      throw err
    }
    if (!body) {
      sendJson(res, 400, { ok: false, reason: 'invalid JSON object' })
      return true
    }
    const rawEntries: unknown[] = []
    if ('entries' in body) {
      if (!Array.isArray(body.entries)) {
        sendJson(res, 400, { ok: false, reason: 'entries must be an array' })
        return true
      }
      if (body.entries.length > PLUGIN_LOG_MAX_BATCH) {
        sendJson(res, 400, {
          ok: false,
          reason: `entries exceeds limit of ${PLUGIN_LOG_MAX_BATCH}`,
        })
        return true
      }
      rawEntries.push(...body.entries)
    } else {
      rawEntries.push(body)
    }
    const parsed: PluginLogInput[] = []
    for (const rawItem of rawEntries) {
      const checked = parsePluginLogInput(rawItem)
      if (!checked.ok) {
        sendJson(res, 400, { ok: false, reason: checked.reason })
        return true
      }
      parsed.push(checked.entry)
    }
    for (const entry of parsed) {
      session.appendPluginLog(entry)
    }
    sendJson(res, 200, { ok: true, count: parsed.length })
    return true
  }

  if (req.method === 'DELETE' && path === '/plugin-logs') {
    if (!session.clearPluginLogs) {
      sendJson(res, 503, { ok: false, reason: 'plugin logs unavailable' })
      return true
    }
    session.clearPluginLogs()
    sendJson(res, 200, { ok: true })
    return true
  }

  // Hub SERVER control — distinct from `/plugins/control`, which drives the
  // *.plugin.mjs files. A skill book and an MCP server are both hub servers, so
  // enable/disable/reload/remove share one route.
  if (req.method === 'POST' && path === '/plugin-servers/control') {
    const body = (await readJson(req)) as { id?: string; op?: string }
    const id = (body.id ?? '').trim()
    const op = (body.op ?? '').trim()
    if (!id || !['toggle', 'remove', 'reload'].includes(op)) {
      sendJson(res, 400, { ok: false, reason: 'id and op (toggle|remove|reload) required' })
      return true
    }
    if (!feed.managePlugin) {
      sendJson(res, 503, { ok: false, reason: 'plugin hub unavailable in this host mode' })
      return true
    }
    const result = await feed.managePlugin(op as 'toggle' | 'remove' | 'reload', id)
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  // ---- POST /plugin-servers { id, name, transport, command?, args?, url?, autoLoad? }
  // Declare an MCP server nobody wrote into config.json. This is the one plugin
  // route that can SPAWN a process, so it is loopback-only: the host binds
  // 127.0.0.1 by default, but `WAW_TUI_HOST_BIND` can widen that, and an open
  // "start this command" endpoint on a LAN is not a feature.
  if (req.method === 'POST' && path === '/plugin-servers') {
    if (opts.loopback === false) {
      sendJson(res, 403, { ok: false, reason: 'servers are declared from this machine only' })
      return true
    }
    const body = (await readJson(req)) as {
      id?: string
      name?: string
      transport?: string
      command?: string
      args?: unknown
      url?: string
      autoLoad?: boolean
    }
    const id = (body.id ?? '').trim()
    const name = (body.name ?? '').trim() || id
    const transport = (body.transport ?? '').trim()
    if (!SERVER_ID.test(id)) {
      sendJson(res, 400, {
        ok: false,
        reason: 'id must match [A-Za-z0-9._:-] and be 1-64 chars',
      })
      return true
    }
    if (transport !== 'stdio' && transport !== 'http' && transport !== 'sse') {
      sendJson(res, 400, { ok: false, reason: 'transport must be stdio|http|sse' })
      return true
    }
    const rawCommand = typeof body.command === 'string' ? body.command : ''
    const command = rawCommand.trim()
    const urlValue = (body.url ?? '').trim()
    if (transport === 'stdio') {
      if (!command) {
        sendJson(res, 400, { ok: false, reason: 'command required for a stdio server' })
        return true
      }
      // The command is spawned without a shell, so control characters (above
      // all newlines) are never a legitimate executable path.
      if (hasControlCharacters(rawCommand)) {
        sendJson(res, 400, {
          ok: false,
          reason: 'command must not contain control characters or newlines',
        })
        return true
      }
    }
    if (transport !== 'stdio') {
      let parsed: URL
      try {
        parsed = new URL(urlValue)
      } catch {
        sendJson(res, 400, { ok: false, reason: 'url must be a valid absolute URL' })
        return true
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        sendJson(res, 400, { ok: false, reason: 'url must be http or https' })
        return true
      }
    }
    if (!feed.addPlugin) {
      sendJson(res, 503, { ok: false, reason: 'plugin hub unavailable in this host mode' })
      return true
    }
    const args = Array.isArray(body.args)
      ? body.args.filter((a): a is string => typeof a === 'string')
      : undefined
    // `declaredBy` is deliberately NOT forwarded: ownership decides what an
    // unload takes back, and a client must not be able to claim another
    // plugin's server.
    const result = await feed.addPlugin({
      id,
      name,
      transport,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(urlValue ? { url: urlValue } : {}),
      ...(body.autoLoad === true ? { autoLoad: true } : {}),
    })
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  if (req.method === 'POST' && path === '/plugins/control') {
    const body = (await readJson(req)) as { name?: string; op?: string }
    const name = (body.name ?? '').trim()
    const op = (body.op ?? '').trim()
    if (!name || !['enable', 'disable', 'reload'].includes(op)) {
      sendJson(res, 400, { ok: false, reason: 'name and op (enable|disable|reload) required' })
      return true
    }
    const result =
      op === 'reload'
        ? await session.reloadPlugin(name)
        : await session.setPluginEnabled(name, op === 'enable')
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }
  return false
}
