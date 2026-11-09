/**
 * `/state` — durable desktop-owned values on the host.
 *
 * These carry the model catalog (API keys included) and per-session model
 * bindings. The behaviour that matters: a round trip survives, a LAN peer
 * cannot read the keys back out, and nothing unbounded lands in meta.sqlite.
 */
import { createServer, type Server } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// `node:sqlite` is a builtin Vite cannot resolve in this runner. The route's
// contract (validation, limits, bandwidth) does not depend on the SQL layer;
// the real SQLite path is exercised by the host smoke test in
// `scripts/pack-tui-host.mjs`.
const { state } = vi.hoisted(() => ({ state: new Map<string, string>() }))
vi.mock('../src/local/meta-db.js', () => ({
  getAppState: (_configDir: string, key: string) => state.get(key) ?? null,
  putAppState: (_configDir: string, key: string, value: string) => {
    state.set(key, value)
  },
  deleteAppState: (_configDir: string, key: string) => {
    state.delete(key)
  },
  closeMetaDb: () => {},
}))

import { sendJson } from '../src/host/http-io.js'
import { handleStateRoutes } from '../src/host/state-routes.js'
import { closeMetaDb } from '../src/local/meta-db.js'

const servers: Server[] = []
const cleanups: Array<() => void> = []

async function harness(loopback = true): Promise<string> {
  const configDir = await mkdtemp(join(tmpdir(), 'waw-state-route-'))
  cleanups.push(() => closeMetaDb())
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleStateRoutes(req, res, url, { configDir, loopback })) return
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
  state.clear()
  for (const cleanup of cleanups.splice(0)) cleanup()
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
})

describe('/state', () => {
  it('round-trips a value and reports deletion', async () => {
    const base = await harness()
    const key = 'waw:desktop:llm-hub'
    const value = JSON.stringify({ version: 1, providers: [{ apiKey: 'sk-secret' }] })

    const empty = await (await fetch(`${base}/state?key=${encodeURIComponent(key)}`)).json()
    expect(empty).toMatchObject({ ok: true, value: null })

    const put = await fetch(`${base}/state`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, value }),
    })
    expect(put.status).toBe(200)

    const read = await (await fetch(`${base}/state?key=${encodeURIComponent(key)}`)).json()
    expect(read.value).toBe(value)

    const del = await (
      await fetch(`${base}/state?key=${encodeURIComponent(key)}`, { method: 'DELETE' })
    ).json()
    expect(del).toMatchObject({ ok: true, deleted: true })
    const gone = await (await fetch(`${base}/state?key=${encodeURIComponent(key)}`)).json()
    expect(gone.value).toBeNull()
  })

  it('refuses a non-loopback caller: these values hold API keys', async () => {
    const base = await harness(false)
    const res = await fetch(`${base}/state?key=waw%3Adesktop%3Allm-hub`)
    expect(res.status).toBe(403)
  })

  it('rejects an invalid key and an oversized value', async () => {
    const base = await harness()
    expect((await fetch(`${base}/state?key=${encodeURIComponent('a b')}`)).status).toBe(400)
    const big = await fetch(`${base}/state`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'big', value: 'x'.repeat(512 * 1024 + 1) }),
    })
    expect(big.status).toBe(413)
  })
})
