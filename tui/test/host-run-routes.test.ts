/**
 * `/resume` and `/run-state` tell a late-joining client what the host is doing.
 *
 * The desktop restarts far more often than the host does. On the way back it
 * asks for the transcript — which on disk still says `running` — and the host
 * must answer with its LIVE view of the turn, or the shell draws a dead turn as
 * Running with no way to answer a question parked inside it.
 */
import { mkdtemp } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// `handleRunRoutes` imports the meta database at module load; these cases never
// touch it.
vi.mock('../src/local/meta-db.js', () => ({}))

import { handleRunRoutes } from '../src/host/run-routes.js'
import { sendJson } from '../src/host/http-io.js'
import type { HostDeps } from '../src/host/host-deps.js'
import type { Feed } from '../src/feed/types.js'

const servers: Server[] = []

async function harness(feed: Partial<Feed>): Promise<string> {
  const deps = {
    session: { feed },
    configDir: await mkdtemp(join(tmpdir(), 'waw-host-run-')),
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleRunRoutes(req, res, url, deps)) return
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

const parked = {
  live: true,
  status: 'awaiting_hitl' as const,
  requestId: 'r1',
  hitl: { id: 'hitl-c1', callId: 'c1', prompt: '继续吗', options: [{ value: 'y', label: '是' }] },
}

describe('run state over HTTP', () => {
  it('opens a body and reports its parked question in one round trip', async () => {
    const base = await harness({
      session: async () => ({ blocks: [{ kind: 'user', text: 'hi' }], title: 't' }),
      runState: async () => parked,
    })
    const res = await fetch(`${base}/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 's1' }),
    })
    const body = (await res.json()) as { run?: unknown; blocks?: unknown[] }
    expect(body.blocks).toHaveLength(1)
    expect(body.run).toEqual(parked)
  })

  it('answers /run-state with the host view, or with nothing', async () => {
    const base = await harness({ runState: async () => parked })
    const live = await fetch(`${base}/run-state?sessionId=s1`)
    expect(await live.json()).toEqual({ ok: true, run: parked })

    const quiet = await harness({ runState: async () => null })
    const idle = await fetch(`${quiet}/run-state?sessionId=s1`)
    expect(await idle.json()).toEqual({ ok: true })
  })
})
