/**
 * `/parallel/all` — the snapshot a reconnecting client needs.
 *
 * Every other parallel route makes the caller name a parent, which is fine for a
 * tray drawing one conversation and useless for a client that just came back and
 * does not yet know which parents had children. The route answers from the same
 * coordinator the per-parent listing does, after the same hydrate, so a restart
 * cannot make it disagree with itself.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The route module reaches the meta cache (node:sqlite) and the session files at
// import time; neither is in play for a snapshot read.
vi.mock('../src/local/meta-db.js', () => ({
  listChildMetaSessions: () => [],
  deleteMetaSession: () => {},
}))
vi.mock('../src/local/history.js', () => ({
  loadSession: async () => null,
  deleteSessionFile: async () => {},
}))

import { handleParallelRoutes } from '../src/host/parallel-routes.js'
import { sendJson } from '../src/host/http-io.js'
import type { HostDeps } from '../src/host/host-deps.js'

const servers: Server[] = []

async function harness(feed: Record<string, unknown>): Promise<string> {
  const deps = {
    session: { feed },
    configDir: '/tmp/waw-parallel-test',
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleParallelRoutes(req, res, url, deps)) return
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

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('GET /parallel/all', () => {
  it('hydrates first, then reports every child across parents', async () => {
    const order: string[] = []
    const tasks = [
      { id: 'c1', parentId: 'p1', title: 'one' },
      { id: 'c2', parentId: 'p2', title: 'two' },
    ]
    const base = await harness({
      parallelHydrate: async () => {
        order.push('hydrate')
      },
      parallelAll: () => {
        order.push('all')
        return tasks
      },
    })
    const res = await fetch(`${base}/parallel/all`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, tasks })
    // A restart leaves nothing in memory; reading before hydrating would report
    // an empty tray for children that are on disk.
    expect(order).toEqual(['hydrate', 'all'])
  })

  it('answers an empty list rather than failing when the feed has neither method', async () => {
    const base = await harness({})
    expect(await (await fetch(`${base}/parallel/all`)).json()).toEqual({ ok: true, tasks: [] })
  })

  it('reports a hydrate failure instead of a silently empty tray', async () => {
    const base = await harness({
      parallelHydrate: async () => {
        throw new Error('disk is gone')
      },
      parallelAll: () => [],
    })
    const res = await fetch(`${base}/parallel/all`)
    expect(res.status).toBe(500)
    expect((await res.json()) as { message: string }).toMatchObject({ message: 'disk is gone' })
  })

  it('keeps the per-parent listing, which is the only place cold rows appear', async () => {
    const base = await harness({
      parallelHydrate: async () => undefined,
      parallelList: vi.fn(() => []),
    })
    const res = await fetch(`${base}/parallel?parentId=p1`)
    expect(res.status).toBe(200)
    expect((await res.json()) as { tasks: unknown[] }).toEqual({ tasks: [] })
  })
})
