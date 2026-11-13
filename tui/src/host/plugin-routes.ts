import { type IncomingMessage, type ServerResponse } from 'node:http'

import { cors, readJson, sendJson } from './http-io.js'

import type { HostDeps } from './host-deps.js'
import { PLUGIN_API_CONTRACT } from '../plugin/api.js'

export async function handlePluginRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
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
