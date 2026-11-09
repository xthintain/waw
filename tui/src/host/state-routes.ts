/**
 * Durable small state owned by the desktop UI (model catalog, per-session
 * model bindings).
 *
 * Why the host: these values contain API keys, and they used to live only in
 * the webview's localStorage. Clearing site data, changing the app's origin or
 * reinstalling the shell silently emptied the model catalog. meta.sqlite is
 * already the host's durable store and survives all of those.
 *
 * The value is an opaque string chosen by the writer (the desktop stores JSON);
 * the route never interprets it.
 *
 *   GET    /state?key=<key>   → { ok, key, value: string | null }
 *   POST   /state  { key, value }  → upsert
 *   DELETE /state?key=<key>   → { ok, deleted: boolean }
 *
 * Loopback only: a LAN peer must not read the API keys back out.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { deleteAppState, getAppState, putAppState } from '../local/meta-db.js'
import { readJson, sendJson } from './http-io.js'

const MAX_KEY_LENGTH = 200
const MAX_VALUE_LENGTH = 512 * 1024
const KEY_PATTERN = /^[A-Za-z0-9._:-]+$/

export type StateRouteContext = {
  configDir: string
  loopback: boolean
}

function cleanKey(raw: string | null): string | null {
  const key = (raw ?? '').trim()
  if (!key || key.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(key)) return null
  return key
}

export async function handleStateRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: StateRouteContext,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (path !== '/state') return false
  if (!ctx.loopback) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }

  if (req.method === 'GET') {
    const key = cleanKey(url.searchParams.get('key'))
    if (!key) {
      sendJson(res, 400, { ok: false, message: 'invalid key' })
      return true
    }
    sendJson(res, 200, { ok: true, key, value: getAppState(ctx.configDir, key) })
    return true
  }

  if (req.method === 'POST') {
    const body = (await readJson(req)) as { key?: unknown; value?: unknown }
    const key = cleanKey(typeof body.key === 'string' ? body.key : null)
    if (!key) {
      sendJson(res, 400, { ok: false, message: 'invalid key' })
      return true
    }
    if (typeof body.value !== 'string') {
      sendJson(res, 400, { ok: false, message: 'value must be a string' })
      return true
    }
    if (body.value.length > MAX_VALUE_LENGTH) {
      sendJson(res, 413, { ok: false, message: 'value too large' })
      return true
    }
    putAppState(ctx.configDir, key, body.value)
    sendJson(res, 200, { ok: true, key })
    return true
  }

  if (req.method === 'DELETE') {
    const key = cleanKey(url.searchParams.get('key'))
    if (!key) {
      sendJson(res, 400, { ok: false, message: 'invalid key' })
      return true
    }
    const existed = getAppState(ctx.configDir, key) !== null
    deleteAppState(ctx.configDir, key)
    sendJson(res, 200, { ok: true, key, deleted: existed })
    return true
  }

  sendJson(res, 405, { ok: false, message: 'method not allowed' })
  return true
}
