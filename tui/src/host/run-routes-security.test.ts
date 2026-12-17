/**
 * Run control gates: an endpoint override never borrows the stored key, the
 * probe only uses a caller-supplied key, and non-loopback callers are refused.
 */
import { mkdtemp } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { probeCalls } = vi.hoisted(() => ({
  probeCalls: [] as Array<Record<string, unknown>>,
}))

vi.mock('@waw/llm-compat', () => ({
  probeRemoteModels: async (args: Record<string, unknown>) => {
    probeCalls.push(args)
    return {
      ok: true,
      models: args.apiKey ? [{ id: 'probe-model' }] : [],
    }
  },
}))

vi.mock('../local/meta-db.js', () => ({
  upsertMetaSession: () => undefined,
}))

import { handleRunRoutes } from './run-routes.js'
import { handleParallelRoutes } from './parallel-routes.js'
import { sendJson } from './http-io.js'
import type { HostDeps } from './host-deps.js'

const servers: Server[] = []

async function harness(opts: { loopback?: boolean } = {}): Promise<{
  base: string
  run: ReturnType<typeof vi.fn>
  regenerate: ReturnType<typeof vi.fn>
  parallelCreate: ReturnType<typeof vi.fn>
}> {
  const run = vi.fn()
  const regenerate = vi.fn(async () => 'ok')
  const parallelCreate = vi.fn(async () => ({ ok: true, task: { id: 'child' } }))
  const feed = {
    run,
    regenerate,
    parallelCreate,
    isRunning: () => false,
    hasSession: () => true,
  }
  const deps = {
    session: { feed },
    configDir: await mkdtemp(join(tmpdir(), 'waw-host-run-sec-')),
  } as unknown as HostDeps
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void (async () => {
      if (await handleRunRoutes(req, res, url, deps, opts)) return
      if (await handleParallelRoutes(req, res, url, deps, opts)) return
      sendJson(res, 404, { ok: false, message: 'not found' })
    })().catch((err: unknown) => {
      sendJson(res, 500, { message: err instanceof Error ? err.message : String(err) })
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, run, regenerate, parallelCreate }
}

const post = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

afterEach(async () => {
  probeCalls.length = 0
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('baseUrl override requires an explicit apiKey', () => {
  it('POST /run rejects a baseUrl without a key and never calls the feed', async () => {
    const h = await harness()
    for (const body of [
      { prompt: 'hi', baseUrl: 'https://attacker.example/v1' },
      { prompt: 'hi', baseUrl: '  https://attacker.example/v1  ', apiKey: '   ' },
    ]) {
      const res = await post(h.base, '/run', body)
      expect(res.status).toBe(400)
    }
    expect(h.run).not.toHaveBeenCalled()
  })

  it('POST /run accepts a baseUrl accompanied by an explicit key', async () => {
    const h = await harness()
    const res = await post(h.base, '/run', {
      prompt: 'hi',
      baseUrl: 'https://other.example/v1',
      apiKey: 'caller-key',
    })
    expect(res.status).toBe(200)
    expect(h.run).toHaveBeenCalledWith(
      'hi',
      expect.objectContaining({ baseUrl: 'https://other.example/v1', apiKey: 'caller-key' }),
    )
  })

  it('POST /regenerate rejects a baseUrl without a key', async () => {
    const h = await harness()
    const res = await post(h.base, '/regenerate', {
      sessionId: 's1',
      baseUrl: 'https://attacker.example/v1',
    })
    expect(res.status).toBe(400)
    expect(h.regenerate).not.toHaveBeenCalled()
  })

  it('POST /parallel rejects a baseUrl without a key', async () => {
    const h = await harness()
    const res = await post(h.base, '/parallel', {
      parentId: 's1',
      prompt: 'child task',
      baseUrl: 'https://attacker.example/v1',
    })
    expect(res.status).toBe(400)
    expect(h.parallelCreate).not.toHaveBeenCalled()
  })
})

describe('POST /llm/probe-models only uses the submitted key', () => {
  it('sends no key when the body omitted one', async () => {
    const h = await harness()
    const res = await post(h.base, '/llm/probe-models', {
      baseUrl: 'https://probe.example/v1',
      wireFormat: 'openai_chat',
    })
    expect(res.status).toBe(200)
    expect(probeCalls).toHaveLength(1)
    expect(probeCalls[0]?.apiKey).toBeUndefined()
    expect(probeCalls[0]?.baseUrl).toBe('https://probe.example/v1')
  })

  it('forwards the caller-supplied key as-is', async () => {
    const h = await harness()
    const res = await post(h.base, '/llm/probe-models', {
      baseUrl: 'https://probe.example/v1',
      apiKey: 'caller-key',
      wireFormat: 'openai_chat',
    })
    expect(res.status).toBe(200)
    expect(probeCalls).toHaveLength(1)
    expect(probeCalls[0]?.apiKey).toBe('caller-key')
  })
})

describe('loopback gate', () => {
  it('refuses run, regenerate, parallel and probe for non-loopback callers', async () => {
    const h = await harness({ loopback: false })
    expect((await post(h.base, '/run', { prompt: 'hi' })).status).toBe(403)
    expect((await post(h.base, '/regenerate', { sessionId: 's1' })).status).toBe(403)
    expect((await post(h.base, '/parallel', { parentId: 's1', prompt: 'child' })).status).toBe(403)
    expect(
      (
        await post(h.base, '/llm/probe-models', {
          baseUrl: 'https://probe.example/v1',
        })
      ).status,
    ).toBe(403)
    expect(h.run).not.toHaveBeenCalled()
    expect(h.regenerate).not.toHaveBeenCalled()
    expect(h.parallelCreate).not.toHaveBeenCalled()
    expect(probeCalls).toHaveLength(0)
  })
})
