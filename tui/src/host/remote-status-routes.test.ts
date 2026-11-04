/**
 * `/remote/workspaces/*` over a real socket.
 *
 * The bridge owns SSH; what these cases pin is the contract the desktop sees:
 * status codes that tell "your request was wrong" apart from "the workspace is
 * down", the canonical location spelling used as the UI key, and the SSE frame
 * shape. The bridge is a stub, so no SSH connection is ever opened here.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { RemoteAgentHealthEvent, RemoteBridge } from './bridge.js'
import { sendJson } from './http-io.js'
import {
  bindRemoteStatusBroadcast,
  handleRemoteStatusRoutes,
  type RemoteStatusRouteDeps,
} from './remote-status-routes.js'

interface Harness {
  base: string
  frames: unknown[]
  probes: Array<{ sshHost: string; root: string }>
  bridge: RemoteBridge
  deps: RemoteStatusRouteDeps
  /** Fire a health event the way the bridge's pool would. */
  emit: (event: RemoteAgentHealthEvent) => void
  close: () => Promise<void>
}

const servers: Server[] = []

function okEvent(sshHost = 'oem', root = '/data1/workspace/infra'): RemoteAgentHealthEvent {
  return { sshHost, root, state: 'ok', at: 1_700_000_000_000 }
}

async function harness(
  overrides: {
    bridge?: Partial<RemoteBridge>
    loopback?: boolean
    loadFails?: boolean
    hydrate?: (configDir: string) => Promise<void>
  } = {},
): Promise<Harness> {
  const frames: unknown[] = []
  const probes: Array<{ sshHost: string; root: string }> = []
  const listeners = new Set<(event: RemoteAgentHealthEvent) => void>()
  const bridge: RemoteBridge = {
    remoteHomeDir: async () => '/home/oem',
    listRemoteDirectory: async () => [],
    remoteAgentStatuses: () => [okEvent()],
    probeRemoteAgent: async (target) => {
      probes.push(target)
      return { ...okEvent(target.sshHost, target.root) }
    },
    onRemoteAgentState: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    ...overrides.bridge,
  }
  const deps: RemoteStatusRouteDeps = {
    loadRemoteBridge: (() =>
      overrides.loadFails
        ? Promise.reject(new Error('remote-bridge missing'))
        : Promise.resolve(bridge)) as RemoteStatusRouteDeps['loadRemoteBridge'],
    hydratePassphrase: overrides.hydrate ?? (async () => undefined),
    configDir: '/tmp/waw-test',
    broadcastPing: (event) => frames.push(event),
    loopback: overrides.loopback ?? true,
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleRemoteStatusRoutes(req, res, url, deps)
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
    base: `http://127.0.0.1:${port}`,
    frames,
    probes,
    bridge,
    deps,
    emit: (event) => {
      for (const listener of listeners) listener(event)
    },
    close: async () => {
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

async function post(base: string, body: unknown) {
  return fetch(`${base}/remote/workspaces/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('remote workspace status', () => {
  it('returns cached health with canonical locations, without probing', async () => {
    const h = await harness()
    const res = await fetch(`${h.base}/remote/workspaces/status`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { statuses: Array<Record<string, unknown>> }
    expect(body.statuses).toEqual([
      { location: 'ssh://oem/data1/workspace/infra', state: 'ok', at: 1_700_000_000_000 },
    ])
    expect(h.probes).toEqual([])
  })

  it('answers an empty list when the bridge cannot load, instead of inventing a failure', async () => {
    const h = await harness({ loadFails: true })
    const res = await fetch(`${h.base}/remote/workspaces/status`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, statuses: [] })
  })

  it('refuses a non-loopback peer', async () => {
    const h = await harness({ loopback: false })
    expect((await fetch(`${h.base}/remote/workspaces/status`)).status).toBe(403)
    expect((await post(h.base, { location: 'ssh://oem/w' })).status).toBe(403)
    expect(h.probes).toEqual([])
  })

  it('probes the workspace it was asked for and hydrates the passphrase first', async () => {
    const calls: string[] = []
    const h = await harness({
      hydrate: async (dir) => {
        calls.push(dir)
      },
    })
    const res = await post(h.base, { location: 'ssh://oem/data1/workspace/infra/' })
    expect(res.status).toBe(200)
    expect(calls).toEqual(['/tmp/waw-test'])
    expect(h.probes).toEqual([{ sshHost: 'oem', root: '/data1/workspace/infra' }])
    expect(await res.json()).toMatchObject({
      ok: true,
      location: 'ssh://oem/data1/workspace/infra',
      state: 'ok',
    })
  })

  it('reports a failed probe as a completed request with state error', async () => {
    const h = await harness({
      bridge: {
        probeRemoteAgent: async () => ({
          sshHost: 'lab',
          root: '/home/user',
          state: 'error',
          error: 'ssh: connect to host lab port 22: Connection refused',
          at: 42,
        }),
      },
    })
    const res = await post(h.base, { location: 'ssh://lab/home/user' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      state: 'error',
      error: 'ssh: connect to host lab port 22: Connection refused',
      at: 42,
    })
  })

  it('rejects a location that is not an ssh workspace', async () => {
    const h = await harness()
    const res = await post(h.base, { location: '/home/xthintain' })
    expect(res.status).toBe(400)
    expect(h.probes).toEqual([])
  })

  it('requires a location', async () => {
    const h = await harness()
    expect((await post(h.base, {})).status).toBe(400)
  })

  it('answers 503 when the bridge cannot probe', async () => {
    const h = await harness({ bridge: { probeRemoteAgent: undefined } })
    expect((await post(h.base, { location: 'ssh://oem/w' })).status).toBe(503)
  })

  it('pushes a remote_agent frame when the bridge reports a change', async () => {
    const h = await harness()
    const off = bindRemoteStatusBroadcast(h.bridge, h.deps.broadcastPing)
    h.emit({ sshHost: 'lab', root: '/home/user', state: 'error', error: 'refused', at: 9 })
    expect(h.frames).toEqual([
      {
        type: 'remote_agent',
        location: 'ssh://lab/home/user',
        state: 'error',
        error: 'refused',
        at: 9,
      },
    ])
    off()
    h.emit(okEvent())
    expect(h.frames).toHaveLength(1)
  })
})

describe('bindRemoteStatusBroadcast', () => {
  it('forwards one frame per health event and binds a bridge only once', () => {
    const frames: unknown[] = []
    let registered = 0
    const listeners: Array<(event: RemoteAgentHealthEvent) => void> = []
    const bridge: RemoteBridge = {
      remoteHomeDir: async () => '/',
      listRemoteDirectory: async () => [],
      onRemoteAgentState: (cb) => {
        registered += 1
        listeners.push(cb)
        return () => undefined
      },
    }
    bindRemoteStatusBroadcast(bridge, (event) => frames.push(event))
    bindRemoteStatusBroadcast(bridge, (event) => frames.push(event))
    expect(registered).toBe(1)

    listeners[0]!({ sshHost: 'oem', root: '/w', state: 'error', error: 'boom', at: 7 })
    expect(frames).toEqual([
      { type: 'remote_agent', location: 'ssh://oem/w', state: 'error', error: 'boom', at: 7 },
    ])
  })

  it('does nothing for a bridge without the hook', () => {
    const frames: unknown[] = []
    const bridge: RemoteBridge = {
      remoteHomeDir: async () => '/',
      listRemoteDirectory: async () => [],
    }
    expect(() => bindRemoteStatusBroadcast(bridge, (event) => frames.push(event))).not.toThrow()
    expect(frames).toEqual([])
  })
})
