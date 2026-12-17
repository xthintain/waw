import { describe, expect, it } from 'vitest'
import type {
  BundledNested,
  BundledNestedInput,
  BundledNestedResult,
  CallToolResult,
} from '../../../plugin/bundled.js'
import type { NodeExecContext } from '../kinds.js'
import type { SubProgressRow } from '../progress.js'
import { executeDynamicAgents } from './execute.js'

function ctx(
  nested: BundledNested,
  overrides: Partial<NodeExecContext> = {},
): { context: NodeExecContext; reports: SubProgressRow[][] } {
  const reports: SubProgressRow[][] = []
  const context: NodeExecContext = {
    runId: 'run-1',
    nodeId: '2',
    sessionId: 's1',
    signal: new AbortController().signal,
    network: 'allow',
    nested,
    callTool: async (): Promise<CallToolResult> => ({ content: [] }),
    reportSubProgress: (rows) => reports.push(rows),
    ...overrides,
  }
  return { context, reports }
}

interface DispatchCallResult {
  isError: boolean
  text: string
  json: Record<string, unknown>
}

/** Call the run-local dispatch tool a nested input was handed. */
async function dispatch(
  input: BundledNestedInput,
  args: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<DispatchCallResult> {
  const tool = input.extraTools?.[0]
  if (!tool) throw new Error('no extraTools were handed to this nested input')
  const res = await tool.handler(args, { signal })
  const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
  let json: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>
  } catch {
    json = {}
  }
  return { isError: res.isError === true, text, json }
}

const ok = (text: string): BundledNestedResult => ({ ok: true, text })

describe('DynamicAgents', () => {
  it('lets the orchestrator dispatch new child agents and reports their rows', async () => {
    const seen: BundledNestedInput[] = []
    const nested: BundledNested = async (input) => {
      seen.push(input)
      if (input.prompt === 'ORCH') {
        const res = await dispatch(input, {
          tasks: [
            { id: 'axis-a', title: '轴 A', prompt: 'SUB a' },
            { id: 'axis-b', title: '轴 B', prompt: 'SUB b' },
          ],
        })
        expect(res.isError).toBe(false)
        expect(res.json.accepted).toEqual(['axis-a', 'axis-b'])
        // dispatch does not block: both are queued/running right after.
        expect((res.json.queued as number) + (res.json.running as number)).toBe(2)
        const waited = await dispatch(input, { action: 'wait' })
        expect(waited.json.settled).toBe(true)
        expect((waited.json.counts as { completed: number }).completed).toBe(2)
        return ok('{"ok":true,"reportPath":".waw/audits/x/AUDIT-REPORT.md"}')
      }
      return ok(`sub:${input.prompt}`)
    }
    const { context, reports } = ctx(nested)
    const out = await executeDynamicAgents(
      { prompt: 'ORCH', system: 'orch-system', max_concurrent: 3, max_nodes: 10, max_depth: 2 },
      context,
    )
    const result = out[0] as {
      ok: boolean
      orchestration: { ok: boolean; text: string }
      nodes: Array<{
        id: string
        title?: string
        state: string
        depth: number
        text?: string
        parentId: string
      }>
      counts: { total: number; completed: number; failed: number }
    }
    expect(result.ok).toBe(true)
    expect(result.orchestration.text).toContain('AUDIT-REPORT.md')
    expect(result.counts).toMatchObject({ total: 2, completed: 2, failed: 0 })
    expect(result.nodes.map((n) => [n.id, n.title, n.state, n.depth])).toEqual([
      ['axis-a', '轴 A', 'completed', 1],
      ['axis-b', '轴 B', 'completed', 1],
    ])
    expect(result.nodes[0]?.text).toContain('sub:SUB a')
    expect(String(out[1])).toContain('动态子 Agent 2/2 完成')
    expect(String(out[1])).toContain('AUDIT-REPORT.md')
    expect(out[2]).toBe('ok')

    // Orchestrator: dispatch tool injected, origin is the workflow node, keeps write_file.
    const orch = seen.find((s) => s.prompt === 'ORCH')!
    expect(orch.extraTools?.map((t) => t.definition.name)).toEqual(['agent::dispatch'])
    expect(orch.origin).toMatchObject({ kind: 'workflow', runId: 'run-1', nodeId: '2' })
    expect(orch.denyTools).toContain('workflow::*')
    expect(orch.denyTools).not.toContain('fs::write_file')
    // Child: read-only deny list, its own unit id in origin.
    const child = seen.find((s) => s.prompt === 'SUB a')!
    expect(child.denyTools).toEqual(
      expect.arrayContaining([
        'fs::write_file',
        'fs::remove',
        'fs::move',
        'cmd::apply_patch',
        'workflow::*',
        'cmd::subagent',
        'misc::ask_human',
      ]),
    )
    expect(child.denyTools).not.toContain('agent::dispatch')
    expect(child.origin).toMatchObject({ role: 'dag-unit', unitId: 'axis-a', nodeId: '2' })

    // Progress rows: role dynamic, parent is the workflow node, terminal states.
    const last = reports.at(-1)!
    expect(last.map((r) => [r.id, r.role, r.status, r.parentId, r.label])).toEqual([
      ['axis-a', 'dynamic', 'completed', '2', '轴 A'],
      ['axis-b', 'dynamic', 'completed', '2', '轴 B'],
    ])
    expect(last[0]?.attempts).toBe(1)
    expect(last[0]?.endedAt).toBeTruthy()
  })

  it('never exceeds max_concurrent', async () => {
    let active = 0
    let peak = 0
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, {
          tasks: ['a', 'b', 'c', 'd'].map((id) => ({ id, prompt: `SUB ${id}` })),
        })
        await dispatch(input, { action: 'wait' })
        return ok('done')
      }
      active += 1
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 15))
      active -= 1
      return ok(`done ${input.prompt}`)
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH', max_concurrent: 2 }, context)
    const result = out[0] as { ok: boolean; counts: { total: number; completed: number } }
    expect(result.ok).toBe(true)
    expect(result.counts).toMatchObject({ total: 4, completed: 4 })
    expect(peak).toBe(2)
  })

  it('lets a child dispatch one more layer up to max_depth, then stops offering the tool', async () => {
    const seen: BundledNestedInput[] = []
    const nested: BundledNested = async (input) => {
      seen.push(input)
      if (input.prompt === 'ORCH') {
        await dispatch(input, { task: { id: 'l1', title: 'L1', prompt: 'SUB L1' } })
        await dispatch(input, { action: 'wait' })
        return ok('done')
      }
      if (input.prompt === 'SUB L1') {
        const res = await dispatch(input, { task: { id: 'l2', title: 'L2', prompt: 'SUB L2' } })
        expect(res.isError).toBe(false)
        expect(res.json.accepted).toEqual(['l2'])
        await dispatch(input, { action: 'wait' })
        return ok('l1 done')
      }
      return ok('l2 done')
    }
    const { context, reports } = ctx(nested)
    const out = await executeDynamicAgents(
      { prompt: 'ORCH', max_depth: 2, max_concurrent: 2 },
      context,
    )
    const result = out[0] as {
      ok: boolean
      nodes: Array<{ id: string; depth: number; state: string }>
      counts: { total: number; completed: number }
    }
    expect(result.ok).toBe(true)
    expect(result.nodes.map((n) => [n.id, n.depth, n.state])).toEqual([
      ['l1', 1, 'completed'],
      ['l2', 2, 'completed'],
    ])
    expect(result.counts.total).toBe(2)
    const grandchild = seen.find((s) => s.prompt === 'SUB L2')!
    expect(grandchild.extraTools).toBeUndefined()
    expect(grandchild.origin).toMatchObject({ role: 'dag-unit', unitId: 'l2' })
    const last = reports.at(-1)!
    expect(last.map((r) => [r.id, r.parentId, r.status])).toEqual([
      ['l1', '2', 'completed'],
      ['l2', 'l1', 'completed'],
    ])
  })

  it('refuses a dispatch past max_depth with a non-empty reason', async () => {
    const nested: BundledNested = async (input) => {
      const res = await dispatch(input, { task: { prompt: 'SUB x' } })
      expect(res.isError).toBe(true)
      expect(res.text).toContain('层级超限')
      expect(res.text).toContain('max_depth=0')
      return ok('done')
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH', max_depth: 0 }, context)
    const result = out[0] as { ok: boolean; counts: { total: number } }
    expect(result.ok).toBe(true)
    expect(result.counts.total).toBe(0)
  })

  it('refuses a dispatch past max_nodes and keeps the accepted ones', async () => {
    const nested: BundledNested = async (input) => {
      if (input.prompt !== 'ORCH') return ok(`sub:${input.prompt}`)
      const first = await dispatch(input, {
        tasks: [
          { id: 'a', prompt: 'SUB a' },
          { id: 'b', prompt: 'SUB b' },
        ],
      })
      expect(first.isError).toBe(false)
      const second = await dispatch(input, { task: { id: 'c', prompt: 'SUB c' } })
      expect(second.isError).toBe(true)
      expect(second.text).toContain('总数超限')
      expect(second.text).toContain('max_nodes=2')
      const all = await dispatch(input, {
        tasks: [
          { id: 'd', prompt: 'SUB d' },
          { id: 'e', prompt: 'SUB e' },
        ],
      })
      expect(all.isError).toBe(true)
      await dispatch(input, { action: 'wait' })
      return ok('done')
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH', max_nodes: 2 }, context)
    const result = out[0] as { ok: boolean; counts: { total: number; completed: number } }
    expect(result.ok).toBe(true)
    expect(result.counts).toMatchObject({ total: 2, completed: 2 })
  })

  it('rejects empty dispatches and duplicate ids without creating nodes', async () => {
    const nested: BundledNested = async (input) => {
      const empty = await dispatch(input, { tasks: [] })
      expect(empty.isError).toBe(true)
      expect(empty.text).toContain('至少需要一个')
      const noPrompt = await dispatch(input, { task: { title: 'x' } })
      expect(noPrompt.isError).toBe(true)
      const dup = await dispatch(input, {
        tasks: [
          { id: 'a', prompt: 'SUB a' },
          { id: 'a', prompt: 'SUB b' },
        ],
      })
      expect(dup.isError).toBe(true)
      expect(dup.text).toContain('重复')
      const status = await dispatch(input, { action: 'status' })
      expect((status.json.counts as { total: number }).total).toBe(0)
      return ok('done')
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH' }, context)
    expect((out[0] as { ok: boolean }).ok).toBe(true)
  })

  it('wait times out with settled=false and the node still completes afterwards', async () => {
    let release: (() => void) | null = null
    let timedOut = false
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, { task: { id: 'slow', title: '慢', prompt: 'SUB slow' } })
        const timed = await dispatch(input, { action: 'wait', timeoutMs: 20 })
        expect(timed.json.settled).toBe(false)
        expect((timed.json.counts as { running: number }).running).toBe(1)
        expect((timed.json.nodes as Array<{ id: string; state: string }>)[0]).toMatchObject({
          id: 'slow',
          state: 'running',
        })
        timedOut = true
        return ok('gave up waiting')
      }
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return ok('slow done')
    }
    const { context } = ctx(nested)
    const pending = executeDynamicAgents({ prompt: 'ORCH', wait_timeout_sec: 1 }, context)
    // Release the slow child only AFTER the orchestrator's wait has timed out:
    // releasing earlier would let the waiter see it completed instead.
    for (let i = 0; i < 200 && !timedOut; i += 1) await new Promise((r) => setTimeout(r, 5))
    expect(timedOut).toBe(true)
    expect(release).toBeTypeOf('function')
    release!()
    const out = await pending
    const result = out[0] as {
      ok: boolean
      nodes: Array<{ id: string; state: string; text?: string }>
      counts: { completed: number }
    }
    expect(result.ok).toBe(true)
    expect(result.nodes[0]).toMatchObject({ id: 'slow', state: 'completed', text: 'slow done' })
    expect(result.counts.completed).toBe(1)
  })

  it('wait with ids only waits for the named nodes', async () => {
    const gate: { release?: () => void } = {}
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, {
          tasks: [
            { id: 'fast', prompt: 'SUB fast' },
            { id: 'slow', prompt: 'SUB slow' },
          ],
        })
        const waited = await dispatch(input, { action: 'wait', ids: ['fast'], timeoutMs: 1000 })
        expect(waited.json.settled).toBe(true)
        expect((waited.json.nodes as Array<{ id: string }>).map((n) => n.id)).toEqual(['fast'])
        return ok('done')
      }
      if (input.prompt === 'SUB slow') {
        await new Promise<void>((resolve) => {
          gate.release = resolve
        })
        return ok('slow')
      }
      return ok('fast')
    }
    const { context } = ctx(nested)
    const pending = executeDynamicAgents({ prompt: 'ORCH', max_concurrent: 2 }, context)
    for (let i = 0; i < 100 && !gate.release; i += 1) await new Promise((r) => setTimeout(r, 5))
    gate.release?.()
    const out = await pending
    expect((out[0] as { counts: { completed: number } }).counts.completed).toBe(2)
  })

  it('records a child failure without silently dropping it', async () => {
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, {
          tasks: [
            { id: 'good', title: '好', prompt: 'SUB good' },
            { id: 'bad', title: '坏', prompt: 'SUB bad' },
          ],
        })
        await dispatch(input, { action: 'wait' })
        return ok('done')
      }
      if (input.prompt === 'SUB bad') return { ok: false, error: 'child exploded' }
      return ok('fine')
    }
    const { context, reports } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH' }, context)
    const result = out[0] as {
      ok: boolean
      nodes: Array<{ id: string; state: string; error?: string }>
      counts: { completed: number; failed: number }
    }
    expect(result.ok).toBe(true)
    expect(result.counts).toMatchObject({ completed: 1, failed: 1 })
    const bad = result.nodes.find((n) => n.id === 'bad')!
    expect(bad.state).toBe('failed')
    expect(bad.error).toContain('child exploded')
    const last = reports.at(-1)!
    const badRow = last.find((r) => r.id === 'bad')!
    expect(badRow.status).toBe('failed')
    expect(badRow.error).toContain('child exploded')
    expect(String(out[1])).toContain('动态子 Agent 1/2 完成')
    expect(String(out[1])).toContain('child exploded')
  })

  it('fails the node when every dispatched child failed', async () => {
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, { task: { id: 'bad', prompt: 'SUB bad' } })
        await dispatch(input, { action: 'wait' })
        return ok('done')
      }
      return { ok: false, error: 'boom' }
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH' }, context)
    const result = out[0] as { ok: boolean; counts: { failed: number } }
    expect(result.ok).toBe(false)
    expect(result.counts.failed).toBe(1)
    expect(String(out[2])).toContain('所有动态子 Agent 都失败')
  })

  it('stops the pool and reports the reason when the orchestrator itself fails', async () => {
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') return { ok: false, error: 'orchestrator exploded' }
      return ok('never')
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH' }, context)
    const result = out[0] as {
      ok: boolean
      orchestration: { ok: boolean; error?: string }
      counts: { total: number; failed: number }
    }
    expect(result.ok).toBe(false)
    expect(result.orchestration.ok).toBe(false)
    expect(result.orchestration.error).toContain('orchestrator exploded')
    expect(String(out[2])).toContain('orchestrator exploded')
  })

  it('throws when the run is aborted while children are in flight', async () => {
    const controller = new AbortController()
    const nested: BundledNested = async (input, signal) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, { task: { id: 'hang', prompt: 'SUB hang' } }, signal)
        controller.abort()
        return ok('done')
      }
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, error: 'aborted' }), {
          once: true,
        })
      })
    }
    const { context } = ctx(nested, { signal: controller.signal })
    await expect(executeDynamicAgents({ prompt: 'ORCH' }, context)).rejects.toThrow(
      'run cancelled or timed out',
    )
  })

  it('requires a prompt', async () => {
    const nested: BundledNested = async () => ok('x')
    const { context } = ctx(nested)
    await expect(executeDynamicAgents({ prompt: '   ' }, context)).rejects.toThrow(
      'DynamicAgents node: prompt required',
    )
  })

  it('advertises the limits on the injected tool schema', async () => {
    let def: {
      name: string
      description?: string
      inputSchema: { properties?: Record<string, unknown> }
    } | null = null
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        const tool = input.extraTools?.[0]
        if (tool) def = tool.definition
        return ok('done')
      }
      return ok('x')
    }
    const { context } = ctx(nested)
    await executeDynamicAgents(
      { prompt: 'ORCH', max_concurrent: 2, max_nodes: 7, max_depth: 3, wait_timeout_sec: 30 },
      context,
    )
    expect(def).not.toBeNull()
    expect(def!.name).toBe('agent::dispatch')
    expect(def!.description).toContain('并发 2')
    expect(def!.description).toContain('总数 7')
    expect(def!.description).toContain('层级 3')
    expect(Object.keys(def!.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['action', 'task', 'tasks', 'ids', 'timeoutMs']),
    )
  })

  it('runs a dependent node only after the node it depends on completes', async () => {
    const order: string[] = []
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        const res = await dispatch(input, {
          tasks: [
            { id: 'a', prompt: 'SUB a' },
            { id: 'b', prompt: 'SUB b', dependsOn: ['a'] },
            { id: 'c', prompt: 'SUB c', dependsOn: ['a'] },
          ],
        })
        expect(res.isError).toBe(false)
        // b and c are BLOCKED on a, so only a is queued.
        expect(res.json.queued).toBe(1)
        const waited = await dispatch(input, { action: 'wait' })
        expect(waited.json.settled).toBe(true)
        return ok('done')
      }
      order.push(input.prompt)
      return ok(`done ${input.prompt}`)
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH', max_concurrent: 3 }, context)
    const result = out[0] as { counts: { completed: number; skipped: number; failed: number } }
    expect(result.counts).toMatchObject({ completed: 3, skipped: 0, failed: 0 })
    expect(order[0]).toBe('SUB a')
    expect(order.slice(1).sort()).toEqual(['SUB b', 'SUB c'])
  })

  it('settles a dependent node as skipped with a reason when its dependency fails', async () => {
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        await dispatch(input, {
          tasks: [
            { id: 'root', prompt: 'SUB bad' },
            { id: 'after', prompt: 'SUB after', dependsOn: ['root'] },
          ],
        })
        const waited = await dispatch(input, { action: 'wait' })
        expect(waited.json.settled).toBe(true)
        return ok('{"ok":true}')
      }
      if (input.prompt === 'SUB bad') return { ok: false, error: 'boom' }
      return ok('should never run')
    }
    const { context, reports } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH', max_concurrent: 2 }, context)
    const result = out[0] as {
      nodes: Array<{ id: string; state: string; error?: string }>
      counts: { completed: number; failed: number; skipped: number }
    }
    expect(result.nodes.find((n) => n.id === 'root')?.state).toBe('failed')
    const after = result.nodes.find((n) => n.id === 'after')!
    expect(after.state).toBe('skipped')
    expect(after.error).toContain('root')
    expect(result.counts.skipped).toBe(1)
    const row = reports.at(-1)!.find((r) => r.id === 'after')!
    expect(row.status).toBe('skipped')
    expect(row.error).toBeTruthy()
    expect(String(out[1])).toContain('跳过')
  })

  it('rejects a dependency on an unknown or later node without creating any node', async () => {
    const calls: string[] = []
    const nested: BundledNested = async (input) => {
      if (input.prompt === 'ORCH') {
        const selfDep = await dispatch(input, {
          task: { id: 'x', prompt: 'SUB x', dependsOn: ['x'] },
        })
        expect(selfDep.isError).toBe(true)
        expect(selfDep.text).toContain('不能依赖自己')
        const forward = await dispatch(input, {
          tasks: [
            { id: 'p', prompt: 'SUB p', dependsOn: ['q'] },
            { id: 'q', prompt: 'SUB q' },
          ],
        })
        expect(forward.isError).toBe(true)
        expect(forward.text).toContain('不存在或排在本批之后')
        const unknown = await dispatch(input, {
          task: { id: 'y', prompt: 'SUB y', dependsOn: ['nope'] },
        })
        expect(unknown.isError).toBe(true)
        const status = await dispatch(input, { action: 'status' })
        expect((status.json.counts as { total: number }).total).toBe(0)
        return ok('done')
      }
      calls.push(input.prompt)
      return ok('x')
    }
    const { context } = ctx(nested)
    const out = await executeDynamicAgents({ prompt: 'ORCH' }, context)
    expect((out[0] as { counts: { total: number } }).counts.total).toBe(0)
    expect(calls).toEqual([])
  })
})
