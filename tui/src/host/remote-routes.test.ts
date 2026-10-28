/**
 * `/remote/agents/*` over a real socket.
 *
 * The hub is tested on its own; what these cases pin is the layer the Go agent
 * actually talks to — the JSON shapes, the status codes it uses to decide whether
 * to re-register, and who is allowed in. `loopback` is injected rather than
 * inferred so the "someone on the LAN with no token" case is testable without a
 * second machine.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { RemoteAgentHub } from '../remote/hub.js'
import { handleRemoteRoutes, type RemoteRouteDeps } from './remote-routes.js'
import { sendJson } from './http-io.js'

interface Harness {
  hub: RemoteAgentHub
  base: string
  close: () => Promise<void>
}

const servers: Server[] = []

async function harness(overrides: Partial<RemoteRouteDeps> = {}): Promise<Harness> {
  const hub = new RemoteAgentHub()
  const deps: RemoteRouteDeps = {
    hub: () => hub,
    hubToken: '',
    loopback: true,
    ...overrides,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleRemoteRoutes(req, res, url, deps)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false, message: 'not found' })
      })
      .catch((err: unknown) => {
        sendJson(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
      })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    hub,
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      hub.dispose()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
})

async function post(base: string, path: string, body: unknown, init: RequestInit = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    body: JSON.stringify(body),
  })
}

describe('remote routes', () => {
  it('registers, polls, replies and resolves the waiting call', async () => {
    const h = await harness()
    const registered = await post(h.base, '/remote/agents/register', {
      agentId: 'pod-a',
      token: 'agent-tok',
      workspace: '/srv/app',
      hostname: 'pod-a.local',
    })
    expect(registered.status).toBe(200)

    const listed = (await (await fetch(`${h.base}/remote/agents`)).json()) as {
      agents: Array<{ agentId: string; workspace: string }>
    }
    expect(listed.agents).toMatchObject([{ agentId: 'pod-a', workspace: '/srv/app' }])

    const call = h.hub.call('pod-a', 'ping', { n: 1 }, { timeoutMs: 2_000 })
    const polled = (await (
      await fetch(`${h.base}/remote/agents/poll?agentId=pod-a&token=agent-tok&wait=200`)
    ).json()) as { requests: Array<{ id: string; method: string; token: string }> }
    expect(polled.requests).toHaveLength(1)
    expect(polled.requests[0]).toMatchObject({ method: 'ping', token: 'agent-tok' })

    const replied = await post(h.base, '/remote/agents/reply', {
      agentId: 'pod-a',
      token: 'agent-tok',
      responses: [{ id: polled.requests[0]!.id, ok: true, result: { pong: true } }],
    })
    expect(await replied.json()).toEqual({ ok: true, accepted: 1, rejected: 0 })
    await expect(call).resolves.toMatchObject({ ok: true, result: { pong: true } })
    await h.close()
  })

  it('answers 404 so a dropped agent knows to register again', async () => {
    const h = await harness()
    const res = await fetch(`${h.base}/remote/agents/poll?agentId=ghost&token=t&wait=1`)
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'offline' })
    await h.close()
  })

  it('requires the bearer token when one is configured', async () => {
    const h = await harness({ hubToken: 'host-secret' })
    const denied = await post(h.base, '/remote/agents/register', { agentId: 'a' })
    expect(denied.status).toBe(403)

    const wrong = await fetch(`${h.base}/remote/agents/poll?agentId=a&token=t`, {
      headers: { Authorization: 'Bearer nope' },
    })
    expect(wrong.status).toBe(403)

    const allowed = await post(
      h.base,
      '/remote/agents/register',
      { agentId: 'a', token: 't' },
      { headers: { Authorization: 'Bearer host-secret' } },
    )
    expect(allowed.status).toBe(200)
    await h.close()
  })

  it('admits loopback only when no token is configured', async () => {
    const h = await harness({ loopback: false })
    const res = await post(h.base, '/remote/agents/register', { agentId: 'a' })
    expect(res.status).toBe(403)
    await expect(res.json()).resolves.toMatchObject({
      message: 'remote control plane requires a bearer token',
    })
    await h.close()
  })

  it('keeps the online list readable from loopback', async () => {
    const h = await harness({ hubToken: 'host-secret' })
    expect((await fetch(`${h.base}/remote/agents`)).status).toBe(200)
    await h.close()
  })

  it('answers 503 when the remote module is switched off', async () => {
    const h = await harness({ hub: () => undefined })
    const res = await post(h.base, '/remote/agents/register', { agentId: 'a' })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ ok: false })
    await h.close()
  })

  it('refuses a reply carrying the wrong agent token', async () => {
    const h = await harness()
    await post(h.base, '/remote/agents/register', { agentId: 'a', token: 'right' })
    const res = await post(h.base, '/remote/agents/reply', {
      agentId: 'a',
      token: 'wrong',
      responses: [],
    })
    expect(res.status).toBe(403)
    await h.close()
  })

  it('leaves unrelated paths to the host', async () => {
    const h = await harness()
    const res = await fetch(`${h.base}/health`)
    expect(res.status).toBe(404)
    await h.close()
  })
})
