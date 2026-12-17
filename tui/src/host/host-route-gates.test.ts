/**
 * Loopback gates on the remaining control-plane route families, and plugin
 * command validation before a stdio server can be spawned.
 */
import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleAssetRoutes } from './asset-routes.js'
import { handleSkillRoutes } from './skill-routes.js'
import { handleWorkflowRoutes } from './workflow-routes.js'
import { handlePluginRoutes } from './plugin-routes.js'
import { sendJson } from './http-io.js'
import type { HostDeps } from './host-deps.js'

const servers: Server[] = []

async function harness(
  feed: Record<string, unknown>,
  opts: { loopback?: boolean } = {},
): Promise<string> {
  const deps = { session: { feed }, INSTANCE: 'test-instance' } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleAssetRoutes(req, res, url, deps, opts)) return
      if (await handleSkillRoutes(req, res, url, deps, opts)) return
      if (
        await handleWorkflowRoutes(req, res, url, {
          api: () => undefined,
          currentSessionId: () => undefined,
          loopback: opts.loopback,
        })
      )
        return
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

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('loopback gates on asset, skill and workflow routes', () => {
  it('asset /events is refused for a non-loopback caller', async () => {
    const base = await harness({}, { loopback: false })
    const res = await fetch(`${base}/events`)
    expect(res.status).toBe(403)
  })

  it('asset /health stays reachable for health checks', async () => {
    const base = await harness({}, { loopback: false })
    const res = await fetch(`${base}/health`)
    expect(res.status).toBe(200)
  })

  it('skill market routes are refused for a non-loopback caller', async () => {
    const search = vi.fn()
    const base = await harness({ pluginMarketSearch: search }, { loopback: false })
    const res = await fetch(`${base}/plugin-market/search?q=pdf`)
    expect(res.status).toBe(403)
    expect(search).not.toHaveBeenCalled()
  })

  it('workflow routes are refused for a non-loopback caller', async () => {
    const base = await harness({}, { loopback: false })
    const res = await fetch(`${base}/workflow/templates`)
    expect(res.status).toBe(403)
  })
})

describe('POST /plugin-servers command validation', () => {
  it('rejects empty commands and control characters/newlines', async () => {
    const addPlugin = vi.fn(async () => ({ ok: true }))
    const base = await harness({ addPlugin })
    for (const command of ['', '   ', 'npx\nmalicious', 'npx\r\nmalicious', 'npx\x00']) {
      const res = await post(base, '/plugin-servers', {
        id: 'pdf',
        name: 'PDF',
        transport: 'stdio',
        command,
      })
      expect(res.status, JSON.stringify(command)).toBe(400)
    }
    expect(addPlugin).not.toHaveBeenCalled()
  })

  it('passes a trimmed command to a hub without spawning through a shell', async () => {
    const addPlugin = vi.fn(async () => ({ ok: true }))
    const base = await harness({ addPlugin })
    const res = await post(base, '/plugin-servers', {
      id: 'pdf',
      name: 'PDF',
      transport: 'stdio',
      command: '  npx  ',
    })
    expect(res.status).toBe(200)
    expect(addPlugin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pdf', transport: 'stdio', command: 'npx' }),
    )
  })
})
