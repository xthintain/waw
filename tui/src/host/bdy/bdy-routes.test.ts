/**
 * `/tree/*` contract over a real socket. The init case is the one that creates
 * projects, so it must be explicit about refusals: non-loopback, missing
 * bdy-core, an empty location and a resolver failure all have to read as
 * failures, never as a created project.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { sendJson } from '../http-io.js'
import { TimelineStageError } from './bdy-timeline.js'
import { handleTreeRoutes, type TreeRouteDeps, type TreeRouteTimeline } from './bdy-routes.js'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolveClose) => server.close(() => resolveClose()))),
  )
})

function timeline(overrides: Partial<TreeRouteTimeline> = {}): TreeRouteTimeline {
  const fake = {
    available: () => true,
    unavailableReason: () => '',
    initProject: async (location: string) => ({
      root: `/projects/${location}`,
      dir: `/projects/${location}/.bdynd`,
      origin: 'fresh_init',
      backupOnce: true,
    }),
    list: async (location: string) => ({
      root: `/projects/${location}`,
      nodes: [],
      checkoutId: null,
      recovered: 'none' as const,
    }),
    snapshot: async () => ({ node: { id: 'c1' }, forked: false }),
    restore: async () => ({ restored: true }),
    bootstrapProject: async (input: { location: string }) => ({
      root: `/projects/${input.location}`,
      initialized: true,
      alreadyMounted: false,
      nodeCount: 1,
      firstSnapshot: true,
      sessionId: 'session-1',
      nodeId: 'c1',
    }),
    pendingBranches: async (location: string) => ({
      root: `/projects/${location}`,
      pending: [{ branch: 'feature', baseSha: 'abc', nodeId: 'fork:1', timeMs: 1 }],
      currentBranch: 'main',
    }),
    consumeBranches: async (location: string) => ({
      root: `/projects/${location}`,
      forks: [
        {
          nodeId: 'fork:1',
          branch: 'feature',
          parentId: 'c1',
          baseSha: 'abc',
          timeMs: 1,
          message: 'fork',
          sessionId: 'session-2',
        },
      ],
      currentBranch: 'feature',
      live: false,
      liveSessions: [],
    }),
    repairProject: async () => ({
      root: '/projects/eng/demo',
      sessionId: 'repair-1',
      started: true,
    }),
    ...overrides,
  }
  return fake as unknown as TreeRouteTimeline
}

async function harness(options: { loopback?: boolean; timeline?: TreeRouteTimeline } = {}) {
  const deps: TreeRouteDeps = {
    timeline: options.timeline ?? timeline(),
    loopback: options.loopback ?? true,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleTreeRoutes(req, res, url, deps)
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

describe('tree routes', () => {
  it('refuses non-loopback callers before any tree work', async () => {
    const base = await harness({ loopback: false })
    const res = await post(base, '/tree/init', { location: 'eng/demo' })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ ok: false })
  })

  it('reports a missing bdy-core as unavailable, not as a failed project', async () => {
    const base = await harness({
      timeline: timeline({
        available: () => false,
        unavailableReason: () => 'bdy-core 未构建',
      }),
    })
    const res = await post(base, '/tree/init', { location: 'eng/demo' })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({
      ok: false,
      available: false,
      message: 'bdy-core 未构建',
    })
  })

  it('requires a location', async () => {
    const base = await harness()
    const res = await post(base, '/tree/init', { location: '   ' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ ok: false, message: 'location is required' })
  })

  it('only accepts POST', async () => {
    const base = await harness()
    const res = await fetch(`${base}/tree/init`)
    expect(res.status).toBe(405)
  })

  it('returns the mount result for the resolved project', async () => {
    const base = await harness()
    const res = await post(base, '/tree/init', { location: 'eng/demo' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      available: true,
      root: '/projects/eng/demo',
      dir: '/projects/eng/demo/.bdynd',
      origin: 'fresh_init',
      backupOnce: true,
    })
  })

  it('surfaces a resolver refusal with its own message', async () => {
    const base = await harness({
      timeline: timeline({
        initProject: async () => {
          throw new Error('不能用主目录做项目时间线')
        },
      }),
    })
    const res = await post(base, '/tree/init', { location: '/home/me' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ ok: false, message: '不能用主目录做项目时间线' })
  })
})

describe('tree bootstrap and branch routes', () => {
  it('returns the bootstrap result', async () => {
    const base = await harness()
    const res = await post(base, '/tree/bootstrap', { location: 'eng/demo', title: 'demo' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      available: true,
      firstSnapshot: true,
      nodeCount: 1,
      sessionId: 'session-1',
    })
  })

  it('reports the failing stage and whether the tree exists', async () => {
    const base = await harness({
      timeline: timeline({
        bootstrapProject: async () => {
          throw new TimelineStageError('snapshot', 'disk full', true)
        },
      }),
    })
    const res = await post(base, '/tree/bootstrap', { location: 'eng/demo' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      ok: false,
      message: 'disk full',
      stage: 'snapshot',
      initialized: true,
    })
  })

  it('lists pending branch creations', async () => {
    const base = await harness()
    const res = await fetch(`${base}/tree/branches/pending?location=eng/demo`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      currentBranch: 'main',
      pending: [{ branch: 'feature', nodeId: 'fork:1' }],
    })
  })

  it('consumes branch creations and returns the fork conversations', async () => {
    const base = await harness()
    const res = await post(base, '/tree/branches/consume', { location: 'eng/demo' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      currentBranch: 'feature',
      forks: [{ nodeId: 'fork:1', sessionId: 'session-2' }],
    })
  })

  it('starts the repair run and needs stage plus location', async () => {
    const base = await harness()
    const res = await post(base, '/tree/repair', {
      location: 'eng/demo',
      stage: 'snapshot',
      message: 'boom',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, sessionId: 'repair-1', started: true })

    const missing = await post(base, '/tree/repair', { location: 'eng/demo' })
    expect(missing.status).toBe(400)
  })
})
