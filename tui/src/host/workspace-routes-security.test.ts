/**
 * SSH routes: the stored unlock secret never leaves the host, blank auto-saves
 * leave it alone, and a destination is validated before it reaches ssh argv.
 */
import { mkdtemp } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { state } = vi.hoisted(() => ({
  state: {
    profile: { name: 'edge', host: 'edge.example' } as Record<string, unknown> | null,
    passphrase: 'old-secret',
    upserts: [] as Array<{ profile?: Record<string, unknown>; passphrase?: string }>,
    verified: [] as string[],
  },
}))

vi.mock('../local/meta-db.js', () => ({
  deleteMetaProject: () => undefined,
  deleteMetaSession: () => undefined,
  getSshProfile: () =>
    state.profile ? { profile: state.profile, passphrase: state.passphrase, updatedAt: 1 } : null,
  listChildMetaSessions: () => [],
  listMetaProjects: () => [],
  listMetaSessions: () => [],
  listSshHosts: () => [],
  markSshHostVerified: (_dir: string, alias: string) => {
    state.verified.push(alias)
  },
  patchMetaSession: () => undefined,
  syncMetaSessionsFromJsonl: async () => undefined,
  upsertMetaProject: () => undefined,
  upsertSshHosts: () => [],
  upsertSshProfile: (
    _dir: string,
    input: { profile?: Record<string, unknown>; passphrase?: string },
  ) => {
    state.upserts.push(input)
    if (input.profile !== undefined) state.profile = input.profile
    if (input.passphrase !== undefined) state.passphrase = input.passphrase
    return { profile: state.profile ?? {}, passphrase: state.passphrase, updatedAt: 2 }
  },
}))

vi.mock('./bridge.js', () => ({
  hydrateBridgePassphrase: async () => undefined,
}))

import { handleWorkspaceRoutes } from './workspace-routes.js'
import { sendJson } from './http-io.js'
import type { HostDeps } from './host-deps.js'

const servers: Server[] = []
const homeCalls: string[] = []
const drivesCalls: string[] = []
const listCalls: Array<{ host: string; dir: string }> = []
const passphraseCalls: string[] = []

async function harness(opts: { loopback?: boolean } = {}): Promise<string> {
  const deps = {
    session: { feed: {} },
    configDir: await mkdtemp(join(tmpdir(), 'waw-host-ssh-')),
    loadRemoteBridge: async () => ({
      setSshPassphrase: (value: string) => {
        passphraseCalls.push(value)
      },
      remoteHomeDir: async (host: string) => {
        homeCalls.push(host)
        return '/home/tester'
      },
      remoteDrives: async (host: string) => {
        drivesCalls.push(host)
        return []
      },
      listRemoteDirectory: async (host: string, dir: string) => {
        listCalls.push({ host, dir })
        return []
      },
    }),
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleWorkspaceRoutes(req, res, url, deps, opts)) return
      sendJson(res, 404, { ok: false, message: 'not found' })
    })().catch((err: unknown) => {
      sendJson(res, 500, { message: err instanceof Error ? err.message : String(err) })
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return `http://127.0.0.1:${port}`
}

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

afterEach(async () => {
  state.profile = { name: 'edge', host: 'edge.example' }
  state.passphrase = 'old-secret'
  state.upserts.length = 0
  state.verified.length = 0
  homeCalls.length = 0
  drivesCalls.length = 0
  listCalls.length = 0
  passphraseCalls.length = 0
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('GET /ssh/settings', () => {
  it('returns hasPassphrase without the plaintext unlock secret', async () => {
    const base = await harness()
    const res = await fetch(`${base}/ssh/settings`)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('old-secret')
    const body = JSON.parse(text) as Record<string, unknown>
    expect(body.hasPassphrase).toBe(true)
    expect('passphrase' in body).toBe(false)

    state.passphrase = ''
    const empty = (await (await fetch(`${base}/ssh/settings`)).json()) as Record<string, unknown>
    expect(empty.hasPassphrase).toBe(false)
    expect('passphrase' in empty).toBe(false)
  })

  it('refuses when the route is not loopback trusted', async () => {
    const base = await harness({ loopback: false })
    const res = await fetch(`${base}/ssh/settings`)
    expect(res.status).toBe(403)
  })
})

describe('POST /ssh/settings blank passphrase preserves the stored secret', () => {
  it('does not overwrite the stored secret with an empty auto-save', async () => {
    const base = await harness()
    const res = await post(base, '/ssh/settings', {
      profile: { name: 'renamed', host: 'edge.example' },
      passphrase: '   ',
    })
    expect(res.status).toBe(200)
    expect(state.passphrase).toBe('old-secret')
    expect(state.upserts[0]).not.toHaveProperty('passphrase')
    expect(passphraseCalls).toEqual(['old-secret'])
  })

  it('stores a non-empty passphrase', async () => {
    const base = await harness()
    const res = await post(base, '/ssh/settings', {
      profile: { name: 'renamed', host: 'edge.example' },
      passphrase: 'new-secret',
    })
    expect(res.status).toBe(200)
    expect(state.passphrase).toBe('new-secret')
    expect(passphraseCalls).toEqual(['new-secret'])
  })

  it('POST /ssh/passphrase ignores a blank value and stores a real one', async () => {
    const base = await harness()
    const blank = await post(base, '/ssh/passphrase', { passphrase: '  ' })
    expect(blank.status).toBe(200)
    expect(state.passphrase).toBe('old-secret')
    expect(state.upserts).toHaveLength(0)
    expect(passphraseCalls).toHaveLength(0)

    const next = await post(base, '/ssh/passphrase', { passphrase: 'fresh' })
    expect(next.status).toBe(200)
    expect(state.passphrase).toBe('fresh')
    expect(passphraseCalls).toEqual(['fresh'])
  })
})

describe('remote host validation', () => {
  const badHosts: unknown[] = [
    '-oProxyCommand=calc',
    '-oProxyCommand=touch pwned',
    ' user@host',
    'user@host\nfoo',
    'user@host\r\n-oProxyCommand=id',
    '',
    '   ',
    'bad host',
    'host;rm -rf /',
    'host$(id)',
    42,
    null,
  ]

  it.each(badHosts.map((host) => [JSON.stringify(host), host]))(
    '/remote/home rejects %s without touching the bridge',
    async (_label, host) => {
      const base = await harness()
      const res = await post(base, '/remote/home', { host })
      expect(res.status).toBe(400)
      expect(homeCalls).toEqual([])
    },
  )

  it('also validates /remote/drives and /remote/list-dir', async () => {
    const base = await harness()
    const drives = await post(base, '/remote/drives', { host: '-oProxyCommand=id' })
    expect(drives.status).toBe(400)
    const list = await post(base, '/remote/list-dir', { host: 'host\nother', path: '/' })
    expect(list.status).toBe(400)
    expect(drivesCalls).toEqual([])
    expect(listCalls).toEqual([])
  })

  it('accepts a valid user@host destination', async () => {
    const base = await harness()
    const res = await post(base, '/remote/home', { host: 'user@example.com' })
    expect(res.status).toBe(200)
    expect(homeCalls).toEqual(['user@example.com'])
    expect(state.verified).toEqual(['user@example.com'])
  })

  it('refuses remote probes when the route is not loopback trusted', async () => {
    const base = await harness({ loopback: false })
    const res = await post(base, '/remote/home', { host: 'example.com' })
    expect(res.status).toBe(403)
    expect(homeCalls).toEqual([])
  })
})
