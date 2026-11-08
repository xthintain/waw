/**
 * The desktop's contract for the netdisk login, over a real socket.
 *
 * The cases that matter are the ones the web page got wrong: "still waiting"
 * must come back as a state, not an error, while a real failure must not be
 * swallowed. The service is a stub — no Go child, no network.
 */
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sendJson } from '../http-io.js'
import {
  handleNetdiskRoutes,
  type NetdiskRouteDeps,
  type NetdiskRouteService,
} from './bdy-netdisk-routes.js'
import { configHome, configPath } from './bdy-credentials.js'

const servers: Server[] = []
const ENV_NAMES = [
  'BDY_APP_KEY',
  'BDY_SECRET_KEY',
  'BDY_ACCESS_TOKEN',
  'BDY_REFRESH_TOKEN',
  'BDY_TOKEN_EXPIRES_AT',
  'BDY_TOKEN_EXPIRES_IN',
] as const
const savedEnv = new Map<string, string | undefined>()

let configDir: string
let projectDir: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'waw-netdisk-route-'))
  projectDir = await mkdtemp(join(tmpdir(), 'waw-netdisk-project-'))
  for (const name of ENV_NAMES) {
    savedEnv.set(name, process.env[name])
    delete process.env[name]
  }
})

afterEach(async () => {
  for (const name of ENV_NAMES) {
    const value = savedEnv.get(name)
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  savedEnv.clear()
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolveClose) => server.close(() => resolveClose()))),
  )
})

type Calls = { status: number; begin: number; poll: Array<string | undefined> }

function service(
  overrides: Partial<NetdiskRouteService> = {},
  calls: Calls = { status: 0, begin: 0, poll: [] },
): NetdiskRouteService {
  return {
    available: () => true,
    unavailableReason: () => '',
    netdiskStatus: async () => {
      calls.status += 1
      return {
        appRoot: '/apps/baiduyunStorage',
        userVisibleRoot: '/我的应用数据/baiduyunStorage',
        remoteRoot: '/apps/baiduyunStorage/nd/repos/p',
        tokenValid: true,
        expiresAt: '2099-01-01T00:00:00Z',
        hasApp: true,
        exception: false,
        reason: '',
        pending: 2,
      }
    },
    netdiskAuthBegin: async () => {
      calls.begin += 1
      return {
        deviceCode: 'device-1',
        userCode: 'ABCD',
        verificationUrl: 'https://openapi.baidu.com/device',
        qrcodeUrl: 'https://openapi.baidu.com/qr.png',
        expiresIn: 300,
        interval: 5,
      }
    },
    netdiskAuthPoll: async (deviceCode: string, root?: string) => {
      calls.poll.push(root)
      if (deviceCode === 'pending') throw new Error('oauth error authorization_pending: wait')
      if (deviceCode === 'denied') throw new Error('oauth error access_denied: no')
      if (deviceCode === 'broken') throw new Error('oauth http status 502')
      return { imported: true }
    },
    ...overrides,
  }
}

async function harness(options: { loopback?: boolean; svc?: NetdiskRouteService } = {}) {
  const deps: NetdiskRouteDeps = {
    service: options.svc ?? service(),
    core: { stopAndWait: async () => undefined },
    configDir,
    loopback: options.loopback ?? true,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleNetdiskRoutes(req, res, url, deps)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false, message: 'not found' })
      })
      .catch((error: unknown) => {
        sendJson(res, 500, {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        })
      })
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return `http://127.0.0.1:${port}`
}

async function post(base: string, path: string, body: unknown) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function saveAppKeys(): Promise<void> {
  await mkdir(configHome(configDir), { recursive: true })
  await writeFile(
    configPath(configDir),
    JSON.stringify({ app_key: 'app-key-1234', secret_key: 'secret-key-1234' }),
    'utf8',
  )
}

describe('netdisk routes', () => {
  it('refuses non-loopback callers', async () => {
    const base = await harness({ loopback: false })
    const res = await fetch(`${base}/tree/netdisk/status`)
    expect(res.status).toBe(403)
  })

  it('answers 503 with the build hint when the binary is missing', async () => {
    const base = await harness({
      svc: service({
        available: () => false,
        unavailableReason: () => 'bdy-core 未构建，先跑 pnpm build:bdy-core',
      }),
    })
    const res = await fetch(`${base}/tree/netdisk/status`)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ available: false })
  })

  it('reports credentials without a project and without calling Go', async () => {
    await saveAppKeys()
    const calls: Calls = { status: 0, begin: 0, poll: [] }
    const base = await harness({ svc: service({}, calls) })
    const res = await fetch(`${base}/tree/netdisk/status`)
    const body = (await res.json()) as Record<string, unknown>
    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      ok: true,
      hasApp: true,
      appSource: 'file',
      appKeyHint: '••••1234',
      needsProject: true,
    })
    expect(calls.status).toBe(0)
  })

  it('adds project sync status when the location resolves', async () => {
    await saveAppKeys()
    const calls: Calls = { status: 0, begin: 0, poll: [] }
    const base = await harness({ svc: service({}, calls) })
    const res = await fetch(
      `${base}/tree/netdisk/status?location=${encodeURIComponent(projectDir)}`,
    )
    const body = (await res.json()) as Record<string, unknown>
    expect(body['needsProject']).toBe(false)
    expect(body['sync']).toMatchObject({ pending: 2, remoteRoot: expect.stringContaining('repos') })
    expect(calls.status).toBe(1)
  })

  it('saves app keys and returns only masked hints', async () => {
    const base = await harness()
    const res = await post(base, '/tree/netdisk/credentials', {
      appKey: 'app-abcdefgh',
      secretKey: 'secret-abcdefgh',
    })
    const body = (await res.json()) as Record<string, unknown>
    expect(res.status).toBe(200)
    expect(body).toMatchObject({ ok: true, hasApp: true, appKeyHint: '••••efgh' })
    expect(JSON.stringify(body)).not.toContain('app-abcdefgh')
    const stored = JSON.parse(await readFile(configPath(configDir), 'utf8')) as Record<
      string,
      unknown
    >
    expect(stored['app_key']).toBe('app-abcdefgh')
    expect((await stat(configPath(configDir))).mode & 0o777).toBe(0o600)
  })

  it('refuses to start a login without app credentials', async () => {
    const calls: Calls = { status: 0, begin: 0, poll: [] }
    const base = await harness({ svc: service({}, calls) })
    const res = await post(base, '/tree/netdisk/auth/begin', {})
    expect(res.status).toBe(400)
    expect(calls.begin).toBe(0)
  })

  it('returns the device code and QR url for a configured app', async () => {
    await saveAppKeys()
    const base = await harness()
    const res = await post(base, '/tree/netdisk/auth/begin', {})
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      deviceCode: 'device-1',
      userCode: 'ABCD',
      qrcodeUrl: 'https://openapi.baidu.com/qr.png',
      interval: 5,
    })
  })

  it('reports pending / denied as states, and a real failure as an error', async () => {
    await saveAppKeys()
    const calls: Calls = { status: 0, begin: 0, poll: [] }
    const base = await harness({ svc: service({}, calls) })

    const pending = await post(base, '/tree/netdisk/auth/poll', { deviceCode: 'pending' })
    expect(pending.status).toBe(200)
    expect(await pending.json()).toMatchObject({ ok: true, state: 'pending' })

    const denied = await post(base, '/tree/netdisk/auth/poll', { deviceCode: 'denied' })
    expect(denied.status).toBe(200)
    expect(await denied.json()).toMatchObject({ ok: true, state: 'denied' })

    const broken = await post(base, '/tree/netdisk/auth/poll', { deviceCode: 'broken' })
    expect(broken.status).toBe(400)
    expect(await broken.json()).toMatchObject({
      ok: false,
      message: expect.stringContaining('502'),
    })
  })

  it('passes the project root so a fresh login can flush the queue', async () => {
    await saveAppKeys()
    const calls: Calls = { status: 0, begin: 0, poll: [] }
    const base = await harness({ svc: service({}, calls) })
    const res = await post(base, '/tree/netdisk/auth/poll', {
      deviceCode: 'done',
      location: projectDir,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, state: 'done' })
    expect(await realpath(projectDir)).toBe(calls.poll[0])
  })
})
