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
      update: async (id: string, patch: { name?: string }) => {
        calls.push({ method: 'update', args: [id, patch] })
        return id === template.id ? { ...template, ...patch } : null
      },
      delete: async (id: string) => {
        calls.push({ method: 'delete', args: [id] })
        // The fake mirrors the store: an unknown id is nothing, and `tpl-builtin`
        // stands in for a pristine built-in (no user file to remove).
        if (id === template.id) return { deleted: true, builtin: false }
        if (id === 'tpl-builtin') return { deleted: false, builtin: true }
        return { deleted: false, builtin: false }
      },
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

async function listen(api: WorkflowModuleApi | null, enabled = true): Promise<string> {
  calls.length = 0
  server = createServer((req, res) => {
    void handleWorkflowRoutes(
      req,
      res,
      new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`),
      { api: () => api ?? undefined, currentSessionId: () => 's-current', enabled: () => enabled },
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

  it('updates a template, validating a prompt it is given', async () => {
    const base = await listen(fakeApi())
    const ok = await fetch(`${base}/workflow/templates/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'tpl-1', name: 'Renamed' }),
    })
    expect(ok.status).toBe(200)
    expect(calls.find((c) => c.method === 'update')?.args).toEqual(['tpl-1', { name: 'Renamed' }])

    // An edit that would store a graph the runner rejects is refused up front.
    calls.length = 0
    const bad = await fetch(`${base}/workflow/templates/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'tpl-1', prompt: { nodeA: { class_type: 'Input' } } }),
    })
    expect(bad.status).toBe(400)
    expect(calls.find((c) => c.method === 'update')).toBeUndefined()

    const unknown = await fetch(`${base}/workflow/templates/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ghost', name: 'x' }),
    })
    expect(unknown.status).toBe(404)
  })

  it('deletes a user template and reports a built-in as undeletable', async () => {
    const base = await listen(fakeApi())
    const removed = await fetch(`${base}/workflow/templates/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'tpl-1' }),
    })
    expect(removed.status).toBe(200)
    expect((await removed.json()) as { restoredBuiltin: boolean }).toMatchObject({
      ok: true,
      deleted: true,
      restoredBuiltin: false,
    })

    const builtin = await fetch(`${base}/workflow/templates/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'tpl-builtin' }),
    })
    expect(builtin.status).toBe(409)
    expect((await builtin.json()) as { builtin: boolean }).toMatchObject({ builtin: true })

    const ghost = await fetch(`${base}/workflow/templates/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'ghost' }),
    })
    expect(ghost.status).toBe(404)
  })

  it('refuses writes while the module is switched off', async () => {
    // `api()` stays resolvable with the module off, so the switch has to be
    // consulted explicitly or a write would land in a module the user disabled.
    const base = await listen(fakeApi(), false)
    const res = await fetch(`${base}/workflow/templates/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'tpl-1', name: 'x' }),
    })
    expect(res.status).toBe(503)
    expect(calls.find((c) => c.method === 'update')).toBeUndefined()
  })
})
