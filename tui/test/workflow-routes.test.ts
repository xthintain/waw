/**
 * The workflow panel's wire surface: templates, runs, start/cancel.
 *
 * These routes are the only way the browser can reach the plugin's module api,
 * so the contract they expose (status codes included) is what the desktop codes
 * against. The module api itself is faked here — the real one is covered by the
 * workflow plugin's own tests.
 */
import { createServer, type AddressInfo, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { handleWorkflowRoutes, type WorkflowModuleApi } from '../src/host/workflow-routes.js'

let server: Server | null = null

type Call = { method: string; args: unknown[] }
const calls: Call[] = []

function fakeApi(overrides: Partial<WorkflowModuleApi> = {}): WorkflowModuleApi {
  const template = {
    id: 'tpl-1',
    name: 'Demo',
    description: '',
    prompt: { nodeA: { class_type: 'Input' } },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const run = {
    id: 'run-live',
    sessionId: 's-current',
    templateId: 'tpl-1',
    status: 'running',
    sandboxMode: 'in-process',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
  return {
    templates: {
      list: async () => [template],
      get: async (id: string) => (id === template.id ? template : null),
      create: async (input: { name: string }) => ({ ...template, ...input, id: 'tpl-2' }),
    },
    runs: {
      list: (sessionId?: string) => (sessionId === 'other' ? [] : [run]),
      start: (input: unknown) => {
        calls.push({ method: 'start', args: [input] })
        return run
      },
      cancel: (runId: string) => runId === 'run-live',
      get: (runId: string) =>
        runId === 'run-live'
          ? run
          : runId === 'run-done'
            ? { ...run, id: 'run-done', status: 'completed' }
            : undefined,
    },
    ...overrides,
  } as unknown as WorkflowModuleApi
}

async function listen(api: WorkflowModuleApi | null): Promise<string> {
  calls.length = 0
  server = createServer((req, res) => {
    void handleWorkflowRoutes(
      req,
      res,
      new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`),
      { api: () => api ?? undefined, currentSessionId: () => 's-current' },
    )
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return `http://127.0.0.1:${port}`
}

afterEach(async () => {
  if (!server) return
  await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = null
})

describe('workflow routes', () => {
  it('lists templates', async () => {
    const base = await listen(fakeApi())
    const res = await fetch(`${base}/workflow/templates`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; templates: Array<{ id: string }> }
    expect(body.ok).toBe(true)
    expect(body.templates.map((t) => t.id)).toEqual(['tpl-1'])
  })

  it('filters runs by sessionId', async () => {
    const base = await listen(fakeApi())
    const all = (await (await fetch(`${base}/workflow/runs`)).json()) as { runs: unknown[] }
    const other = (await (await fetch(`${base}/workflow/runs?sessionId=other`)).json()) as {
      runs: unknown[]
    }
    expect(all.runs).toHaveLength(1)
    expect(other.runs).toEqual([])
  })

  it('starts a stored template on the current session', async () => {
    const api = fakeApi()
    const base = await listen(api)
    const res = await fetch(`${base}/workflow/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'tpl-1' }),
    })
    expect(res.status).toBe(200)
    const input = calls.find((c) => c.method === 'start')?.args[0] as {
      sessionId: string
      templateId: string
      prompt: Record<string, unknown>
    }
    expect(input.sessionId).toBe('s-current')
    expect(input.templateId).toBe('tpl-1')
    expect(input.prompt).toEqual({ nodeA: { class_type: 'Input' } })
  })

  it('rejects a run without a graph', async () => {
    const base = await listen(fakeApi())
    const res = await fetch(`${base}/workflow/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(res.status).toBe(400)
    expect(calls).toEqual([])
  })

  it('reports 404 for an unknown template', async () => {
    const base = await listen(fakeApi())
    const res = await fetch(`${base}/workflow/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'nope' }),
    })
    expect(res.status).toBe(404)
  })

  it('distinguishes a live run (200), a finished one (409) and an unknown one (404)', async () => {
    const base = await listen(fakeApi())
    const live = await fetch(`${base}/workflow/runs/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: 'run-live' }),
    })
    expect(live.status).toBe(200)

    const finished = await fetch(`${base}/workflow/runs/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: 'run-done' }),
    })
    expect(finished.status).toBe(409)

    const unknown = await fetch(`${base}/workflow/runs/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: 'ghost' }),
    })
    expect(unknown.status).toBe(404)
  })

  it('answers 503 when the workflow module is off', async () => {
    const base = await listen(null)
    const res = await fetch(`${base}/workflow/templates`)
    expect(res.status).toBe(503)
  })
})
