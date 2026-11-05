/**
 * `/remote/workspaces/*`: whether a remote workspace's agent is alive.
 *
 * This is the read side of the SSH remote agent, next to the control plane in
 * `remote-routes.ts` (which is the Go agents dialling IN, a different thing).
 * The truth lives in the host's bridge; this module only translates:
 *
 *   GET  /remote/workspaces/status        cached health of every workspace
 *   POST /remote/workspaces/probe         { location } — open it and verify
 *
 * A probe is a real side effect — it may start the agent on the remote host —
 * which is why it is a POST and why the sidebar only calls it for a row the user
 * has actually opened. GET never spawns anything.
 *
 * Health changes are pushed to the UI as an untyped `remote_agent` SSE frame
 * via `broadcastPing`: the value is derived, so replaying an old one after a
 * reconnect would be worse than sending nothing.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

import { formatRemoteLocation, parseRemoteLocation } from '../agent/session-workspace.js'
import type { RemoteAgentHealthEvent, RemoteBridge, loadRemoteBridge } from './bridge.js'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'

/** A probe body is a location plus nothing else. */
const MAX_PROBE_BODY = 1 << 16

const PROBE_TIMEOUT_MS = 25_000

export interface RemoteStatusRouteDeps {
  loadRemoteBridge: typeof loadRemoteBridge
  /** Re-apply the saved key passphrase so an encrypted key is not a false failure. */
  hydratePassphrase: (configDir: string) => Promise<void>
  configDir: string
  broadcastPing: (event: unknown) => void
  /** The probe opens an SSH connection; only this machine may ask for it. */
  loopback: boolean
}

/** Bridges already wired to the SSE sink — bind once per process. */
const bound = new WeakSet<RemoteBridge>()

/** The wire shape shared by the GET body and the SSE frame. */
function healthPayload(event: RemoteAgentHealthEvent): Record<string, unknown> | null {
  const location = formatRemoteLocation(event.sshHost, event.root)
  if (!location) return null
  return {
    location,
    state: event.state,
    ...(event.error ? { error: event.error } : {}),
    at: event.at,
  }
}

/**
 * Forward bridge health changes to every SSE client.
 *
 * Returns an unbind function. Binding twice for one bridge would double every
 * frame, so the bridge object itself is the once-marker.
 */
export function bindRemoteStatusBroadcast(
  bridge: RemoteBridge,
  broadcastPing: (event: unknown) => void,
): () => void {
  if (!bridge || bound.has(bridge) || typeof bridge.onRemoteAgentState !== 'function') {
    return () => {}
  }
  bound.add(bridge)
  const off = bridge.onRemoteAgentState((event) => {
    const payload = healthPayload(event)
    if (payload) broadcastPing({ type: 'remote_agent', ...payload })
  })
  return () => {
    bound.delete(bridge)
    off()
  }
}

export async function handleRemoteStatusRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: RemoteStatusRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/remote/workspaces')) return false

  if (path === '/remote/workspaces/status' && req.method === 'GET') {
    if (!deps.loopback) {
      sendJson(res, 403, { ok: false, message: 'remote workspace status is local-only' })
      return true
    }
    try {
      const bridge = await deps.loadRemoteBridge()
      const statuses = (bridge.remoteAgentStatuses?.() ?? [])
        .map(healthPayload)
        .filter((item): item is Record<string, unknown> => item !== null)
      sendJson(res, 200, { ok: true, statuses })
    } catch {
      // No bridge (or a broken one) means nothing has been observed yet; the
      // sidebar draws grey rather than inventing a failure.
      sendJson(res, 200, { ok: true, statuses: [] })
    }
    return true
  }

  if (path === '/remote/workspaces/probe' && req.method === 'POST') {
    if (!deps.loopback) {
      sendJson(res, 403, { ok: false, message: 'remote workspace probe is local-only' })
      return true
    }
    let body: Record<string, unknown> | undefined
    try {
      body = await readJsonObject(req, MAX_PROBE_BODY)
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { ok: false, code: 'too_large', message: err.message })
        return true
      }
      throw err
    }
    const location = typeof body?.location === 'string' ? body.location.trim() : ''
    if (!location) {
      sendJson(res, 400, { ok: false, message: 'location required' })
      return true
    }
    const target = parseRemoteLocation(location)
    if (!target) {
      sendJson(res, 400, {
        ok: false,
        message: '远程工作区须为 ssh://主机别名/绝对路径',
      })
      return true
    }

    let bridge: RemoteBridge
    try {
      bridge = await deps.loadRemoteBridge()
    } catch (err) {
      sendJson(res, 503, {
        ok: false,
        message: err instanceof Error ? err.message : 'remote bridge unavailable',
      })
      return true
    }
    const probe = bridge.probeRemoteAgent
    if (typeof probe !== 'function') {
      sendJson(res, 503, { ok: false, message: 'remote bridge cannot probe' })
      return true
    }

    try {
      await deps.hydratePassphrase(deps.configDir)
    } catch {
      /* the probe reports the auth failure itself */
    }

    const health = await probe(
      { sshHost: target.sshHost, root: target.root },
      { timeoutMs: PROBE_TIMEOUT_MS },
    )
    const canonical = formatRemoteLocation(target.sshHost, target.root)
    sendJson(res, 200, {
      ok: true,
      location: canonical,
      // A failed probe is still a successful request: the HTTP layer says the
      // probe finished, `state` says what it found.
      state: health?.state === 'ok' ? 'ok' : 'error',
      ...(health?.error ? { error: health.error } : {}),
      at: health?.at ?? Date.now(),
    })
    return true
  }

  return false
}
