import { type IncomingMessage, type ServerResponse } from 'node:http'

import { cors, hasControlCharacters, readJson, sendJson } from './http-io.js'

import type { HostDeps } from './host-deps.js'
import { PLUGIN_API_CONTRACT } from '../plugin/api.js'

/** A server id a client may name: no path separators, no spaces, no surprises. */
const SERVER_ID = /^[A-Za-z0-9._:-]{1,64}$/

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
    // `contract` lets the webview refuse files from a host built against a
    // different plugin API instead of evaluating them against the wrong one.
    sendJson(res, 200, { files: session.pluginFiles(), contract: PLUGIN_API_CONTRACT })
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
    const file = decodeURIComponent(path.slice('/plugin-modules/'.length)).trim()
    if (!file) {
      sendJson(res, 400, { ok: false, reason: 'file required' })
      return true
    }
    const result = session.pluginModule(file)
    if (!result.ok) {
      sendJson(res, 404, result)
      return true
    }
    cors(res)
    res.writeHead(200, {
      'Content-Type': result.contentType,
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(result.body),
    })
    res.end(result.body)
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
