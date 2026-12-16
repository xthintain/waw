/**
 * `/design-tree/*` host routes: the seam between HTTP and the design service.
 *
 * Covers module-disabled 503, GET/update/reject/run/cancel success and refusal
 * paths, `allow_non_atomic` forwarding, and body-size rejection.
 */
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDesignService,
  type DesignService,
  type DesignVerifier,
  type DesignVerifierOutcome,
} from '../plugins/design-tree/service.js'
import type {
  DesignRunPort,
  DesignRunStartInput,
  DesignRunSummary,
} from '../plugins/design-tree/run/ports.js'
import { handleDesignTreeRoutes, type DesignTreeRouteDeps } from './design-tree-routes.js'
import { sendJson } from './http-io.js'

const servers: Array<{ close: () => Promise<void> }> = []
const dirs: string[] = []

function fakeRunPort(): DesignRunPort & { cancelled: string[] } {
  let next = 0
  const cancelled: string[] = []
  const waiting = new Map<
    string,
    { input: DesignRunStartInput; resolve: (summary: DesignRunSummary) => void }
  >()
  const port: DesignRunPort & { cancelled: string[] } = {
    cancelled,
    async startFromTemplate(_templateId, input) {
      next += 1
      const id = `run-${next}`
      const summary: DesignRunSummary = {
        id,
        status: 'running',
        createdAt: new Date().toISOString(),
      }
      waiting.set(id, { input, resolve: () => undefined })
      return summary
    },
    watch() {
      return () => undefined
    },
    wait(id) {
      return new Promise<DesignRunSummary>((resolve) => {
        const row = waiting.get(id)
        if (!row) {
          resolve({ id, status: 'cancelled', createdAt: new Date().toISOString() })
          return
        }
        row.resolve = resolve
      })
    },
    cancel(id) {
      const row = waiting.get(id)
      if (!row) return false
      cancelled.push(id)
      row.resolve({ id, status: 'cancelled', createdAt: new Date().toISOString() })
      waiting.delete(id)
      return true
    },
  }
  return port
}

interface Harness {
  base: string
  root: string
  service: DesignService
  runPort: DesignRunPort & { cancelled: string[] }
  featureId: string
  capId: string
}

async function harness(
  options: { disabled?: boolean; currentSession?: string; verifier?: DesignVerifier } = {},
): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'waw-design-routes-'))
  dirs.push(root)
  const runPort = fakeRunPort()
  const service = createDesignService(root, undefined, options.verifier, () => runPort)
  await service.open({ title: '项目' }, 's1')
  const mod = await service.addNode({ kind: 'module', title: '模块', tag: 'tag' }, 's1')
  const moduleId = mod.tree?.nodes[0]?.id
  if (!moduleId) throw new Error('module missing')
  const feat = await service.addNode(
    { parentId: moduleId, kind: 'feature', title: '功能', tag: 'tag' },
    's1',
  )
  const featureId = feat.tree?.nodes.find((node) => node.kind === 'feature')?.id
  if (!featureId) throw new Error('feature missing')
  const cap = await service.addNode(
    { parentId: featureId, kind: 'capability', title: '能力', tag: 'tag' },
    's1',
  )
  const capId = cap.tree?.nodes.find((node) => node.kind === 'capability')?.id
  if (!capId) throw new Error('capability missing')

  const deps: DesignTreeRouteDeps = {
    api: () => (options.disabled ? undefined : service),
    currentSessionId: () => options.currentSession,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleDesignTreeRoutes(req, res, url, deps)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false })
      })
      .catch((err) => sendJson(res, 500, { ok: false, message: String(err) }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, root, service, runPort, featureId, capId }
}

async function post(base: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('design-tree routes', () => {
  it('returns 503 when the module is disabled and 400 without a session', async () => {
    const disabled = await harness({ disabled: true })
    const refused = await fetch(`${disabled.base}/design-tree?sessionId=s1`)
    expect(refused.status).toBe(503)
    expect((await refused.json()) as { message: string }).toMatchObject({ ok: false })

    const noSession = await harness()
    const missing = await fetch(`${noSession.base}/design-tree`)
    expect(missing.status).toBe(400)
  })

  it('GET reads the current session tree', async () => {
    const h = await harness({ currentSession: 's1' })
    const res = await fetch(`${h.base}/design-tree`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; tree: { title: string } | null }
    expect(body.ok).toBe(true)
    expect(body.tree?.title).toBe('项目')
  })

  it('POST /design-tree/update validates the body and writes the node', async () => {
    const h = await harness()
    const missing = await post(h.base, '/design-tree/update', { sessionId: 's1', nodeId: h.capId })
    expect(missing.status).toBe(400)

    const ok = await post(h.base, '/design-tree/update', {
      sessionId: 's1',
      nodeId: h.capId,
      tag: '新验收',
    })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as {
      ok: boolean
      tree: { nodes: Array<{ id: string; tag: string }> }
    }
    expect(body.ok).toBe(true)
    expect(body.tree.nodes.find((node) => node.id === h.capId)?.tag).toBe('新验收')
  })

  it('POST /design-tree/reject refuses non-awaiting nodes and accepts awaiting ones', async () => {
    const h = await harness()
    const refused = await post(h.base, '/design-tree/reject', {
      sessionId: 's1',
      nodeId: h.capId,
      note: '不行',
    })
    expect(refused.status).toBe(409)

    await h.service.startNode(h.capId, 's1')
    await h.service.completeNode({ nodeId: h.capId }, 's1')
    const ok = await post(h.base, '/design-tree/reject', {
      sessionId: 's1',
      nodeId: h.capId,
      note: '不行',
    })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { tree: { nodes: Array<{ id: string; status: string }> } }
    expect(body.tree.nodes.find((node) => node.id === h.capId)?.status).toBe('in_progress')
  })

  it('POST /design-tree/run rejects non-atomic leaves and honours allow_non_atomic', async () => {
    const h = await harness()
    const nonAtomic =
      '## 概述\n- 交付一\n- 交付二\n\n## 机制\n- 决定：说明\n\n## 验收\n- 单测\n- 集成'
    await h.service.updateNode({ nodeId: h.capId, tag: nonAtomic }, 's1')

    const refused = await post(h.base, '/design-tree/run', { sessionId: 's1' })
    expect(refused.status).toBe(409)
    const refusedBody = (await refused.json()) as { message: string }
    expect(refusedBody.message).toContain('不是原子计划')

    const allowed = await post(h.base, '/design-tree/run', {
      sessionId: 's1',
      allow_non_atomic: true,
    })
    expect(allowed.status).toBe(200)
    const body = (await allowed.json()) as {
      ok: boolean
      tree: { execution?: { status: string } }
    }
    expect(body.ok).toBe(true)
    expect(body.tree.execution?.status).toBe('running')
  })

  it('POST /design-tree/run/cancel stops a live run and refuses when idle', async () => {
    const h = await harness()
    const idle = await post(h.base, '/design-tree/run/cancel', { sessionId: 's1' })
    expect(idle.status).toBe(409)

    await post(h.base, '/design-tree/run', { sessionId: 's1' })
    const started = await post(h.base, '/design-tree/run/cancel', { sessionId: 's1' })
    expect(started.status).toBe(200)
    expect(h.runPort.cancelled).toHaveLength(1)
    await vi.waitFor(async () => {
      expect((await h.service.read('s1'))?.execution?.status).toBe('cancelled')
    })
    const again = await post(h.base, '/design-tree/run/cancel', { sessionId: 's1' })
    expect(again.status).toBe(409)
  })

  it('POST /design-tree/verify/cancel cancels a live verification and refuses when idle', async () => {
    let release: (value: DesignVerifierOutcome) => void = () => {}
    const cancel = vi.fn(() => true)
    const verifier: DesignVerifier = {
      cancel,
      start: async () => ({
        ok: true,
        runId: 'run-verify',
        result: new Promise<DesignVerifierOutcome>((resolve) => {
          release = resolve
        }),
      }),
    }
    const h = await harness({ verifier })
    const idle = await post(h.base, '/design-tree/verify/cancel', { sessionId: 's1' })
    expect(idle.status).toBe(409)

    const tree = await h.service.read('s1')
    if (!tree) throw new Error('tree missing')
    for (const node of tree.nodes) {
      await h.service.startNode(node.id, 's1')
      await h.service.completeNode({ nodeId: node.id }, 's1')
      await h.service.confirmNodes([node.id], 's1')
    }
    const pending = h.service.verify('s1')
    await vi.waitFor(async () => {
      expect((await h.service.read('s1'))?.verification?.status).toBe('running')
    })

    const cancelled = await post(h.base, '/design-tree/verify/cancel', { sessionId: 's1' })
    expect(cancelled.status).toBe(200)
    const body = (await cancelled.json()) as {
      ok: boolean
      tree: { verification?: { status: string; issues: Array<{ code: string }> } }
    }
    expect(body.ok).toBe(true)
    expect(body.tree.verification?.status).toBe('failed')
    expect(body.tree.verification?.issues[0]?.code).toBe('interrupted')
    expect(cancel).toHaveBeenCalledWith('run-verify')

    release({ ok: true, checked: 1, issues: [] })
    expect((await pending).ok).toBe(false)

    const again = await post(h.base, '/design-tree/verify/cancel', { sessionId: 's1' })
    expect(again.status).toBe(409)
  })

  it('rejects an oversized update body with 413', async () => {
    const h = await harness()
    const res = await post(h.base, '/design-tree/update', {
      sessionId: 's1',
      nodeId: h.capId,
      tag: 'a'.repeat((1 << 20) + 100),
    })
    expect(res.status).toBe(413)
  })
})
