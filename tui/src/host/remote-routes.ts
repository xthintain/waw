/**
 * `/remote/agents/*`: the HTTP side of the remote control plane.
 *
 * The Go agent registers, long-polls, and posts replies; the desktop's own UI
 * reads the online list. Everything else is the hub's job (`src/remote/hub.ts`),
 * so this module is only transport + authorization.
 *
 * WHO MAY TALK
 *
 * Two layers, because they answer different questions:
 *   - The HOST layer decides whether this peer may use the control plane at all.
 *     With `WAW_TUI_REMOTE_HUB_TOKEN` set, a bearer token is required (the agent
 *     is configured with the same value). Without it, only loopback may register
 *     or poll — an agent on another machine must be given a token, not merely
 *     allowed in because the host bound wide.
 *   - The HUB layer checks the agent's own `token` on every poll and reply, so a
 *     second process cannot claim an id that is already registered. That check
 *     lives in the hub because it also applies to in-process callers.
 *
 * The online list is a read of this program's own state, so loopback may always
 * read it; a remote UI still needs the bearer.
 */
import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RemoteAgentHub, RemoteResponse } from '../remote/hub.js'
import { RemoteHubError } from '../remote/hub.js'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'

/** Register/reply bodies are small; anything larger is not one of ours. */
const MAX_CONTROL_BODY = 1 << 20

export interface RemoteRouteDeps {
  /** The module's hub, or undefined when the `remote` module is off/absent. */
  hub: () => RemoteAgentHub | undefined
  /** `WAW_TUI_REMOTE_HUB_TOKEN`, empty when the host is loopback-only. */
  hubToken: string
  /** Whether this request came from loopback. */
  loopback: boolean
}

function bearer(req: IncomingMessage): string {
  const raw = req.headers.authorization ?? ''
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : ''
}

function equal(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  // Length is not secret; timingSafeEqual refuses unequal buffers.
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Whether an AGENT may use the control plane.
 *
 * A configured token is mandatory — a token on the host and none on the agent is
 * a misconfiguration, not permission. Without one, the plane is closed to
 * anything that is not loopback.
 */
function agentAllowed(req: IncomingMessage, deps: RemoteRouteDeps): boolean {
  if (deps.hubToken) return equal(bearer(req), deps.hubToken)
  return deps.loopback
}

/** The online list is local state, so loopback may always read it. */
function listAllowed(req: IncomingMessage, deps: RemoteRouteDeps): boolean {
  if (deps.hubToken && equal(bearer(req), deps.hubToken)) return true
  return deps.loopback
}

function hubOr503(res: ServerResponse, deps: RemoteRouteDeps): RemoteAgentHub | undefined {
  const hub = deps.hub()
  if (!hub) {
    sendJson(res, 503, {
      ok: false,
      reason: 'remote module is disabled; enable it in /modules to accept agents',
    })
  }
  return hub
}

function fail(res: ServerResponse, err: unknown): void {
  if (err instanceof RemoteHubError) {
    const status = err.code === 'offline' ? 404 : err.code === 'forbidden' ? 403 : 400
    sendJson(res, status, { ok: false, code: err.code, message: err.message })
    return
  }
  sendJson(res, 500, {
    ok: false,
    message: err instanceof Error ? err.message : String(err),
  })
}

/** True when the request was a remote-control route and has been answered. */
export async function handleRemoteRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: RemoteRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/remote/agents')) return false

  // ---- GET /remote/agents ------------------------------------------------
  if (path === '/remote/agents' && req.method === 'GET') {
    if (!listAllowed(req, deps)) {
      sendJson(res, 403, { ok: false, message: 'remote control plane is not open to this peer' })
      return true
    }
    const hub = hubOr503(res, deps)
    if (!hub) return true
    sendJson(res, 200, { ok: true, agents: hub.listOnline() })
    return true
  }

  // ---- POST /remote/agents/register --------------------------------------
  if (path === '/remote/agents/register' && req.method === 'POST') {
    if (!agentAllowed(req, deps)) {
      sendJson(res, 403, { ok: false, message: 'remote control plane requires a bearer token' })
      return true
    }
    const hub = hubOr503(res, deps)
    if (!hub) return true
    let body: Record<string, unknown> | undefined
    try {
      body = await readJsonObject(req, MAX_CONTROL_BODY)
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { ok: false, code: 'too_large', message: err.message })
        return true
      }
      throw err
    }
    if (!body) {
      sendJson(res, 400, { ok: false, message: 'body must be a JSON object' })
      return true
    }
    const result = hub.register({
      agentId: String(body.agentId ?? ''),
      token: body.token === undefined ? '' : String(body.token),
      ...(body.workspace === undefined ? {} : { workspace: String(body.workspace) }),
      ...(body.hostname === undefined ? {} : { hostname: String(body.hostname) }),
    })
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  // ---- GET /remote/agents/poll?agentId=&token=&wait= ----------------------
  if (path === '/remote/agents/poll' && req.method === 'GET') {
    if (!agentAllowed(req, deps)) {
      sendJson(res, 403, { ok: false, message: 'remote control plane requires a bearer token' })
      return true
    }
    const hub = hubOr503(res, deps)
    if (!hub) return true
    const agentId = url.searchParams.get('agentId') ?? ''
    const token = url.searchParams.get('token') ?? ''
    const wait = Number(url.searchParams.get('wait') ?? '')
    try {
      const requests = await hub.poll(
        agentId,
        token,
        Number.isFinite(wait) && wait > 0 ? wait : undefined,
      )
      sendJson(res, 200, { ok: true, requests })
    } catch (err) {
      fail(res, err)
    }
    return true
  }

  // ---- POST /remote/agents/reply -----------------------------------------
  if (path === '/remote/agents/reply' && req.method === 'POST') {
    if (!agentAllowed(req, deps)) {
      sendJson(res, 403, { ok: false, message: 'remote control plane requires a bearer token' })
      return true
    }
    const hub = hubOr503(res, deps)
    if (!hub) return true
    let body: Record<string, unknown> | undefined
    try {
      body = await readJsonObject(req, MAX_CONTROL_BODY)
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { ok: false, code: 'too_large', message: err.message })
        return true
      }
      throw err
    }
    if (!body) {
      sendJson(res, 400, { ok: false, message: 'body must be a JSON object' })
      return true
    }
    try {
      const result = hub.reply(
        String(body.agentId ?? ''),
        String(body.token ?? ''),
        Array.isArray(body.responses) ? (body.responses as RemoteResponse[]) : [],
      )
      sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      fail(res, err)
    }
    return true
  }

  sendJson(res, 404, { ok: false, message: `not found: ${path}` })
  return true
}
