/**
 * `/plugin-market/*` and the hub-server control route.
 *
 * The routes are the seam between the desktop panel and the feed; these cases
 * pin validation, the 503 a host without the market must give, and that an
 * install refusal reaches the UI as the reason it can show verbatim.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleSkillRoutes } from '../src/host/skill-routes.js'
import { handlePluginRoutes } from '../src/host/plugin-routes.js'
import { sendJson } from '../src/host/http-io.js'
import type { HostDeps } from '../src/host/host-deps.js'

const servers: Server[] = []

async function harness(
  feed: Record<string, unknown>,
  opts: { loopback?: boolean } = {},
): Promise<string> {
  const deps = { session: { feed } } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleSkillRoutes(req, res, url, deps)) return
      if (await handlePluginRoutes(req, res, url, deps, opts)) return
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

describe('GET /plugin-market/search', () => {
  it('answers 503 when the feed has no market', async () => {
    const base = await harness({})
    const res = await fetch(`${base}/plugin-market/search?q=pdf`)
    expect(res.status).toBe(503)
  })

  it('rejects a query shorter than two characters', async () => {
    const search = vi.fn()
    const base = await harness({ pluginMarketSearch: search })
    const res = await fetch(`${base}/plugin-market/search?q=p`)
    expect(res.status).toBe(400)
    expect(search).not.toHaveBeenCalled()
  })

  it('passes the sources it knows and clamps the limit', async () => {
    const search = vi.fn(async () => ({ query: 'pdf', hits: [] }))
    const base = await harness({ pluginMarketSearch: search })
    const res = await fetch(
      `${base}/plugin-market/search?q=pdf&sources=github,npm,clawhub&limit=99`,
    )
    expect(res.status).toBe(200)
    expect(search).toHaveBeenCalledWith({ q: 'pdf', sources: ['github', 'clawhub'], limit: 30 })
  })
})

describe('POST /plugin-market/resolve and /install', () => {
  it('rejects an unknown source', async () => {
    const base = await harness({ pluginResolveSkill: vi.fn() })
    const res = await fetch(`${base}/plugin-market/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'npm', ref: 'x' }),
    })
    expect(res.status).toBe(400)
  })

  it('returns an install refusal as 400 with its reason', async () => {
    const install = vi.fn(async () => {
      throw new Error('仓库中没有可定位的 SKILL.md')
    })
    const base = await harness({ pluginInstallSkill: install })
    const res = await fetch(`${base}/plugin-market/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'github', ref: 'acme/mcp' }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { message: string }
    expect(body.message).toContain('SKILL.md')
  })

  it('returns the installed skill on success', async () => {
    const install = vi.fn(async () => ({ ok: true, id: 'pdf', kind: 'skill' }))
    const base = await harness({ pluginInstallSkill: install })
    const res = await fetch(`${base}/plugin-market/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'clawhub', ref: 'awspace/pdf', name: 'pdf' }),
    })
    expect(res.status).toBe(200)
    expect(install).toHaveBeenCalledWith({
      source: 'clawhub',
      ref: 'awspace/pdf',
      name: 'pdf',
    })
  })
})

describe('POST /plugin-servers/control', () => {
  it('forwards remove to the hub', async () => {
    const managePlugin = vi.fn(async () => ({ ok: true }))
    const base = await harness({ managePlugin })
    const res = await fetch(`${base}/plugin-servers/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'pdf', op: 'remove' }),
    })
    expect(res.status).toBe(200)
    expect(managePlugin).toHaveBeenCalledWith('remove', 'pdf')
  })

  it('refuses an unsupported op', async () => {
    const managePlugin = vi.fn()
    const base = await harness({ managePlugin })
    const res = await fetch(`${base}/plugin-servers/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'pdf', op: 'install' }),
    })
    expect(res.status).toBe(400)
    expect(managePlugin).not.toHaveBeenCalled()
  })
})

describe('POST /plugin-servers (declare a server)', () => {
  const post = (base: string, body: unknown) =>
    fetch(`${base}/plugin-servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('declares a stdio server and never forwards declaredBy', async () => {
    const addPlugin = vi.fn(async () => ({ ok: true }))
    const base = await harness({ addPlugin })
    const res = await post(base, {
      id: 'pdf',
      name: 'PDF',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pdf-mcp'],
      autoLoad: true,
      // Ownership decides what an unload takes back; a client must not claim it.
      declaredBy: 'someone-else',
    })
    expect(res.status).toBe(200)
    expect(addPlugin).toHaveBeenCalledWith({
      id: 'pdf',
      name: 'PDF',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pdf-mcp'],
      autoLoad: true,
    })
  })

  it('refuses a malformed id, an unknown transport and a stdio server with no command', async () => {
    const addPlugin = vi.fn(async () => ({ ok: true }))
    const base = await harness({ addPlugin })
    for (const body of [
      { id: '../etc', name: 'x', transport: 'stdio', command: 'x' },
      { id: 'ok', name: 'x', transport: 'smtp', command: 'x' },
      { id: 'ok', name: 'x', transport: 'stdio' },
      { id: 'ok', name: 'x', transport: 'http', url: 'ftp://x' },
    ]) {
      const res = await post(base, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
    }
    expect(addPlugin).not.toHaveBeenCalled()
  })

  it('is loopback only, because it spawns a process', async () => {
    const addPlugin = vi.fn(async () => ({ ok: true }))
    const base = await harness({ addPlugin }, { loopback: false })
    const res = await post(base, { id: 'pdf', name: 'PDF', transport: 'stdio', command: 'npx' })
    expect(res.status).toBe(403)
    expect(addPlugin).not.toHaveBeenCalled()
  })

  it('passes a hub refusal through as the reason the panel can show', async () => {
    const base = await harness({
      addPlugin: async () => ({ ok: false, reason: 'id "pdf" is already declared' }),
    })
    const res = await post(base, { id: 'pdf', name: 'PDF', transport: 'stdio', command: 'npx' })
    expect(res.status).toBe(400)
    expect((await res.json()) as { reason: string }).toMatchObject({
      reason: 'id "pdf" is already declared',
    })
  })

  it('answers 503 when the feed has no hub', async () => {
    const base = await harness({})
    const res = await post(base, { id: 'pdf', name: 'PDF', transport: 'stdio', command: 'npx' })
    expect(res.status).toBe(503)
  })
})
