/**
 * The `workflow::*` surface, end to end against a fake host: template CRUD on a
 * real temp directory, graph tools, and a run that actually executes.
 *
 * The fake host is deliberately minimal — the seams the plugin uses are
 * `tools.register` / `tools.call` / `emit` / `nested` / `paths` — so a plugin that
 * grows a hidden dependency on the rest of the program fails here rather than in
 * the desktop shell.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../feed/events.js'
import type { BundledHost, ToolDefinition, ToolHandler } from '../../plugin/bundled.js'
import type { ToolContext } from '../../agent/types.js'
import { WorkflowRuns } from './runs.js'
import { WorkflowTemplateStore } from './templates.js'
import { registerWorkflowTools, unregisterWorkflowTools, WORKFLOW_TOOL_NAMES } from './tools.js'
import type { WorkflowPrompt } from './types.js'

interface Harness {
  host: BundledHost
  call: (name: string, args: Record<string, unknown>, sessionId?: string) => Promise<unknown>
  raw: (name: string) => ToolHandler
  emitted: { event: AgentEvent; sessionId?: string }[]
  templates: WorkflowTemplateStore
  runs: WorkflowRuns
  bindings: Map<string, string>
  close: () => void
}

interface ToolText {
  content: { type: string; text: string }[]
  isError?: boolean
}

async function harness(): Promise<Harness> {
  const configDir = await mkdtemp(join(tmpdir(), 'waw-workflow-'))
  const handlers = new Map<string, ToolHandler>()
  const emitted: { event: AgentEvent; sessionId?: string }[] = []

  const host = {
    tools: {
      register: (definition: ToolDefinition, handler: ToolHandler) => {
        if (handlers.has(definition.name)) return { ok: false, reason: 'already registered' }
        handlers.set(definition.name, handler)
        return { ok: true }
      },
      unregister: (name: string) => handlers.delete(name),
      call: async (name: string) => ({
        content: [{ type: 'text' as const, text: `${name} ran` }],
      }),
    },
    paths: { workspaceRoot: configDir, configDir },
    session: { setTitle: () => {} },
    mode: 'cli' as const,
    emit: (event: AgentEvent, sessionId?: string) => {
      emitted.push({ event, ...(sessionId ? { sessionId } : {}) })
    },
    wake: async () => ({ ok: true }),
    nested: async () => ({ ok: true, text: 'nested reply' }),
  } as unknown as BundledHost

  const templates = new WorkflowTemplateStore(configDir)
  const runs = new WorkflowRuns({
    nested: host.nested,
    callTool: async (name) => ({
      content: [{ type: 'text' as const, text: `${name} ran` }],
    }),
    emitStatus: (run) =>
      host.emit({ type: 'workflow_run_updated', runId: run.id, status: run.status }, run.sessionId),
  })
  const bindings = new Map<string, string>()
  registerWorkflowTools({ host, templates, runs, bindings })

  const ctx = (sessionId?: string): ToolContext => ({
    requestId: 'test',
    signal: new AbortController().signal,
    workspaceRoot: configDir,
    ...(sessionId ? { sessionId } : {}),
  })

  return {
    host,
    call: (name, args, sessionId) => {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`tool not registered: ${name}`)
      return handler(args, ctx(sessionId)) as unknown as Promise<ToolText>
    },
    raw: (name) => {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`tool not registered: ${name}`)
      return handler
    },
    emitted,
    templates,
    runs,
    bindings,
    close: () => {
      unregisterWorkflowTools(host)
      void rm(configDir, { recursive: true, force: true })
    },
  }
}

const graph: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'hello' } },
  '2': { class_type: 'Output', inputs: { value: ['1', 0], key: 'out' } },
}

function json(result: unknown): unknown {
  return JSON.parse((result as ToolText).content[0]!.text)
}

async function settled(h: Harness, runId: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const run = h.runs.get(runId)
    if (run && run.status !== 'queued' && run.status !== 'running') return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`run ${runId} did not settle`)
}

describe('workflow tools', () => {
  let h: Harness

  beforeEach(async () => {
    h = await harness()
  })

  afterEach(() => {
    h.close()
  })

  it('registers the whole family and unregisters it on unload', () => {
    for (const name of WORKFLOW_TOOL_NAMES) expect(h.raw(name)).toBeTypeOf('function')
    unregisterWorkflowTools(h.host)
    expect(() => h.raw('workflow::run')).toThrow('tool not registered')
  })

  it('lists node kinds and filters by category', async () => {
    const all = json(await h.call('workflow::list_nodes', {})) as { class_type: string }[]
    expect(all.map((n) => n.class_type)).toContain('Agent')
    const inputs = json(await h.call('workflow::list_nodes', { category: 'input' })) as {
      category: string
    }[]
    expect(inputs.every((n) => n.category === 'input')).toBe(true)
  })

  it('reports an unknown class_type as a tool error', async () => {
    const r = (await h.call('workflow::get_node_info', { class_type: 'Nope' })) as ToolText
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('unknown class_type')
  })

  it('saves, lists, reads and updates a template on disk', async () => {
    const saved = json(await h.call('workflow::save_template', { name: 'T', prompt: graph })) as {
      id: string
    }
    const listed = json(await h.call('workflow::list_templates', {})) as {
      id: string
      builtin?: boolean
    }[]
    // The module also ships the built-in explore templates; this assertion is
    // about the user's saved graph being listed alongside them.
    expect(listed.filter((t) => !t.builtin).map((t) => t.id)).toEqual([saved.id])

    const updated = json(
      await h.call('workflow::update_template', { templateId: saved.id, name: 'T2' }),
    ) as { name: string }
    expect(updated.name).toBe('T2')

    const read = json(await h.call('workflow::get_template', { templateId: saved.id })) as {
      prompt: WorkflowPrompt
    }
    expect(read.prompt['1']?.class_type).toBe('InputText')
  })

  it('validates by templateId without round-tripping the graph', async () => {
    const saved = json(await h.call('workflow::save_template', { name: 'T', prompt: graph })) as {
      id: string
    }
    const ok = json(await h.call('workflow::validate', { templateId: saved.id })) as { ok: boolean }
    expect(ok.ok).toBe(true)

    const empty = (await h.call('workflow::validate', {})) as ToolText
    expect(empty.isError).toBe(true)
  })

  it('patches a template incrementally and refuses to write an invalid result', async () => {
    const saved = json(await h.call('workflow::save_template', { name: 'T', prompt: graph })) as {
      id: string
    }
    const patched = json(
      await h.call('workflow::patch_template', {
        templateId: saved.id,
        ops: [{ op: 'setInput', nodeId: '1', field: 'text', value: 'world' }],
      }),
    ) as { applied: number; validation: { ok: boolean } }
    expect(patched.applied).toBe(1)
    expect(patched.validation.ok).toBe(true)
    const stored = await h.templates.get(saved.id)
    expect(stored?.prompt['1']?.inputs?.text).toBe('world')

    // An Agent node with no prompt does not validate, so the write is withheld.
    const bad = json(
      await h.call('workflow::patch_template', {
        templateId: saved.id,
        ops: [{ op: 'addNode', nodeId: '3', class_type: 'Agent' }],
      }),
    ) as { validation: { ok: boolean }; note?: string }
    expect(bad.validation.ok).toBe(false)
    expect(bad.note).toBeTruthy()
    expect((await h.templates.get(saved.id))?.prompt['3']).toBeUndefined()
  })

  it('builds a link tuple', async () => {
    expect(json(await h.call('workflow::build_link', { src_node_id: '1', slot: 0 }))).toEqual({
      link: ['1', 0],
      hint: '将 link 写入目标节点 inputs 某字段',
    })
  })

  it('runs a graph, emits status changes and collects outputs', async () => {
    const summary = json(await h.call('workflow::run', { prompt: graph }, 's1')) as {
      id: string
      status: string
      sandboxMode: string
    }
    expect(summary.status).toBe('queued')
    expect(summary.sandboxMode).toBe('in-process')

    await settled(h, summary.id)
    const run = h.runs.get(summary.id)
    expect(run?.status).toBe('completed')
    expect(run?.outputs).toEqual({ out: 'hello' })

    const statuses = h.emitted
      .map((e) => e.event)
      .filter(
        (e): e is Extract<AgentEvent, { type: 'workflow_run_updated' }> =>
          e.type === 'workflow_run_updated',
      )
      .map((e) => e.status)
    expect(statuses).toEqual(['queued', 'running', 'completed'])
  })

  it('binds a template when it is run, so fill_run can use it', async () => {
    const saved = json(await h.call('workflow::save_template', { name: 'T', prompt: graph })) as {
      id: string
    }
    const unbound = (await h.call('workflow::fill_run', { fills: {} }, 's2')) as ToolText
    expect(unbound.isError).toBe(true)
    expect(unbound.content[0]!.text).toContain('未绑定')

    const summary = json(await h.call('workflow::run', { templateId: saved.id }, 's2')) as {
      id: string
    }
    await settled(h, summary.id)
    expect(h.bindings.get('s2')).toBe(saved.id)

    const filled = json(
      await h.call('workflow::fill_run', { fills: { '1.text': 'filled' } }, 's2'),
    ) as { id: string; appliedFills: Record<string, unknown>; availableSlots: string[] }
    expect(filled.appliedFills).toEqual({ '1.text': 'filled' })
    expect(filled.availableSlots).toEqual(['1.text'])
    await settled(h, filled.id)
    expect(h.runs.get(filled.id)?.outputs).toEqual({ out: 'filled' })
  })

  it('refuses to run without a graph or a session', async () => {
    const noGraph = (await h.call('workflow::run', {}, 's1')) as ToolText
    expect(noGraph.isError).toBe(true)
    expect(noGraph.content[0]!.text).toContain('需要提供图')

    const noSession = (await h.call('workflow::run', { prompt: graph })) as ToolText
    expect(noSession.isError).toBe(true)
    expect(noSession.content[0]!.text).toContain('sessionId')
  })

  // The submission snapshot says `queued` forever; these two are the only way
  // a caller learns the run finished (and the only fix for a model concluding
  // the engine never started).
  it('tells the caller that run returned a submission snapshot', async () => {
    const summary = json(await h.call('workflow::run', { prompt: graph }, 's1')) as {
      id: string
      hint: string
    }
    expect(summary.hint).toContain('workflow::get_run')
    await settled(h, summary.id)
  })

  it('reads a settled run back, with outputs', async () => {
    const summary = json(await h.call('workflow::run', { prompt: graph }, 's1')) as { id: string }
    await settled(h, summary.id)

    const run = json(await h.call('workflow::get_run', { runId: summary.id }, 's1')) as {
      id: string
      status: string
      outputs: Record<string, unknown>
      progress: { done: number; total: number }
      nodes: { id: string; status: string }[]
      hint: string
    }
    expect(run.id).toBe(summary.id)
    expect(run.status).toBe('completed')
    expect(run.outputs).toEqual({ out: 'hello' })
    expect(run.progress).toEqual({ done: 2, total: 2 })
    expect(run.nodes.every((n) => n.status === 'completed')).toBe(true)
    expect(run.hint).toContain('终态')
  })

  it('defaults get_run to the session’s latest run and scopes by session', async () => {
    const first = json(await h.call('workflow::run', { prompt: graph }, 's1')) as { id: string }
    await settled(h, first.id)
    const second = json(await h.call('workflow::run', { prompt: graph }, 's1')) as { id: string }
    await settled(h, second.id)

    const latest = json(await h.call('workflow::get_run', {}, 's1')) as { id: string }
    expect(latest.id).toBe(second.id)

    const other = (await h.call('workflow::get_run', { runId: first.id }, 's2')) as ToolText
    expect(other.isError).toBe(true)
    expect(other.content[0]!.text).toContain('another session')

    const none = (await h.call('workflow::get_run', {}, 's2')) as ToolText
    expect(none.isError).toBe(true)
    expect(none.content[0]!.text).toContain('还没有工作流 Run')
  })

  it('errors on an unknown runId', async () => {
    const missing = (await h.call('workflow::get_run', { runId: 'nope' }, 's1')) as ToolText
    expect(missing.isError).toBe(true)
    expect(missing.content[0]!.text).toContain('run not found')
  })

  it('omits outputs when includeOutputs is false', async () => {
    const summary = json(await h.call('workflow::run', { prompt: graph }, 's1')) as { id: string }
    await settled(h, summary.id)
    const run = json(
      await h.call('workflow::get_run', { runId: summary.id, includeOutputs: false }, 's1'),
    ) as { outputs?: unknown; status: string }
    expect(run.status).toBe('completed')
    expect(run.outputs).toBeUndefined()
  })

  it('lists the session’s runs newest first, without outputs', async () => {
    const saved = json(await h.call('workflow::save_template', { name: 'T', prompt: graph })) as {
      id: string
    }
    const first = json(await h.call('workflow::run', { templateId: saved.id }, 's1')) as {
      id: string
    }
    await settled(h, first.id)
    const second = json(await h.call('workflow::run', { prompt: graph }, 's1')) as { id: string }
    await settled(h, second.id)
    const elsewhere = json(await h.call('workflow::run', { prompt: graph }, 's2')) as {
      id: string
    }
    await settled(h, elsewhere.id)

    const list = json(await h.call('workflow::list_runs', {}, 's1')) as {
      total: number
      runs: {
        id: string
        templateId?: string
        status: string
        outputs?: unknown
        nodes?: unknown
        createdAt: string
      }[]
    }
    expect(list.total).toBe(2)
    expect(list.runs.map((r) => r.id)).toEqual([second.id, first.id])
    expect(list.runs[1]!.templateId).toBe(saved.id)
    expect(list.runs.every((r) => r.status === 'completed')).toBe(true)
    // Compact rows: the list is for picking an id, not for reading a run.
    expect(list.runs.every((r) => r.outputs === undefined)).toBe(true)
    expect(list.runs.every((r) => r.nodes === undefined)).toBe(true)

    const limited = json(await h.call('workflow::list_runs', { limit: 1 }, 's1')) as {
      total: number
      runs: { id: string }[]
    }
    expect(limited.total).toBe(2)
    expect(limited.runs).toHaveLength(1)
    expect(limited.runs[0]!.id).toBe(second.id)
  })

  it('discovers and runs the built-in preflight-audit template, filling its scope slot', async () => {
    const listed = json(await h.call('workflow::list_templates', {}, 's1')) as {
      id: string
      builtin: boolean
    }[]
    const audit = listed.find((t) => t.id === 'preflight-audit')
    expect(audit?.builtin).toBe(true)

    // No trigger: a manual run is allowed (unlike the design-tree template).
    const summary = json(
      await h.call('workflow::run', { templateId: 'preflight-audit' }, 's3'),
    ) as { id: string; templateId?: string }
    expect(summary.templateId).toBe('preflight-audit')
    await settled(h, summary.id)
    const run = h.runs.get(summary.id)
    expect(run?.status).toBe('completed')
    expect(run?.outputs?.result).toBeTruthy()
    expect(h.bindings.get('s3')).toBe('preflight-audit')

    // The scope is node 1 (InputText): fill_run replaces it without a whole graph.
    const filled = json(
      await h.call('workflow::fill_run', { fills: { '1.text': '只审计 tui/src/agent' } }, 's3'),
    ) as { id: string; availableSlots: string[] }
    expect(filled.availableSlots).toEqual(['1.text'])
    await settled(h, filled.id)
    expect(h.runs.get(filled.id)?.status).toBe('completed')
  })
})
