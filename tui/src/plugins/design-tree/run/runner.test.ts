import { describe, expect, it } from 'vitest'
import type { DesignExecution, DesignExecutionEntry, DesignTree } from '@waw/shared-types'
import type { BundledNested, BundledNestedResult } from '../../../plugin/bundled.js'
import { addNode, createDesignTree } from '../tree.js'
import { INTEGRATE_SYSTEM } from './prompt.js'
import { normalizeMaxConcurrent, runDesignExecution } from './runner.js'

const AT = '2026-01-01T00:00:00.000Z'

function makeTree(
  leaves: Array<{
    id: string
    title: string
    dependsOn?: string[]
    status?: 'awaiting_confirmation'
  }>,
): DesignTree {
  const created = createDesignTree({ id: 'tree', sessionId: 's1', title: '项目', at: AT })
  if (!created.ok) throw new Error(created.error)
  let tree = created.tree
  const add = (input: Parameters<typeof addNode>[1]): void => {
    const result = addNode(tree, input)
    if (!result.ok) throw new Error(result.error)
    tree = result.tree
  }
  add({ id: 'm', parentId: null, kind: 'module', title: '模块', tag: 'tag', at: AT })
  add({ id: 'f', parentId: 'm', kind: 'feature', title: '功能', tag: 'tag', at: AT })
  for (const leaf of leaves) {
    add({
      id: leaf.id,
      parentId: 'f',
      kind: 'capability',
      title: leaf.title,
      tag: `## 架构\n改 \`src/${leaf.id}.ts\``,
      ...(leaf.dependsOn ? { dependsOn: leaf.dependsOn } : {}),
      at: AT,
    })
  }
  if (leaves.some((leaf) => leaf.status === 'awaiting_confirmation')) {
    tree = {
      ...tree,
      nodes: tree.nodes.map((node) =>
        leaves.some((leaf) => leaf.id === node.id && leaf.status === 'awaiting_confirmation')
          ? { ...node, status: 'awaiting_confirmation' as const }
          : node,
      ),
    }
  }
  return tree
}

function executionFor(entries: DesignExecutionEntry[]): DesignExecution {
  return {
    id: 'run-1',
    status: 'running',
    phase: 'implementing',
    startedAt: AT,
    maxConcurrent: 3,
    entries,
  }
}

function units(tree: DesignTree): DesignExecutionEntry[] {
  return tree.nodes
    .filter((node) => node.kind === 'capability' || node.kind === 'description')
    .filter((node) => node.status === 'pending')
    .map((node) => ({
      nodeId: node.id,
      state: 'waiting' as const,
      dependsOn: [...(node.dependsOn ?? [])],
      attempts: 0,
    }))
}

interface FakeCall {
  nodeId: string
  attempt: number
  system?: string
}

type Handler = (call: FakeCall, signal: AbortSignal) => Promise<BundledNestedResult>

function fakeNested(handler: Handler): {
  nested: BundledNested
  calls: FakeCall[]
  events: string[]
} {
  const calls: FakeCall[] = []
  const events: string[] = []
  const attempts = new Map<string, number>()
  const nested: BundledNested = async (input, signal) => {
    if (input.system === INTEGRATE_SYSTEM) {
      const call: FakeCall = { nodeId: '<integration>', attempt: 1, system: input.system }
      calls.push(call)
      events.push('start:<integration>')
      const result = await handler(call, signal)
      events.push('end:<integration>')
      return result
    }
    const id = /本次只实现这个节点：\[[^\]]+\] .*?（([^）]+)）/.exec(input.prompt)?.[1]
    if (!id) throw new Error(`prompt 缺少节点 id：${input.prompt.slice(0, 80)}`)
    const attempt = (attempts.get(id) ?? 0) + 1
    attempts.set(id, attempt)
    const call: FakeCall = {
      nodeId: id,
      attempt,
      ...(input.system ? { system: input.system } : {}),
    }
    calls.push(call)
    events.push(`start:${id}`)
    const result = await handler(call, signal)
    events.push(`end:${id}`)
    return result
  }
  return { nested, calls, events }
}

function okReport(id: string): BundledNestedResult {
  return {
    ok: true,
    text: `说明\n{"ok":true,"summary":"实现了 ${id}","files":["src/${id}.ts"],"tests":"vitest ok"}`,
  }
}

const integrationOk: BundledNestedResult = {
  ok: true,
  text: '{"ok":true,"command":"pnpm test","summary":"接线完成，测试通过","rounds":1}',
}

describe('normalizeMaxConcurrent', () => {
  it('defaults to 3, floors at 1 and caps at 6', () => {
    expect(normalizeMaxConcurrent(undefined)).toBe(3)
    expect(normalizeMaxConcurrent(Number.NaN)).toBe(3)
    expect(normalizeMaxConcurrent(0)).toBe(1)
    expect(normalizeMaxConcurrent(4.7)).toBe(4)
    expect(normalizeMaxConcurrent(9)).toBe(6)
  })
})

describe('runDesignExecution', () => {
  it('waits for a dependency before dispatching the dependent node', async () => {
    const tree = makeTree([
      { id: 'a', title: '基础' },
      { id: 'b', title: '下游', dependsOn: ['a'] },
    ])
    const { nested, events } = fakeNested(async (call) => {
      if (call.nodeId === '<integration>') return integrationOk
      await new Promise((resolve) => setTimeout(resolve, call.nodeId === 'a' ? 25 : 5))
      return okReport(call.nodeId)
    })
    const applied: DesignExecution[] = []
    const result = await runDesignExecution({
      execution: executionFor(units(tree)),
      tree,
      sessionId: 's1',
      satisfied: [],
      nested,
      signal: new AbortController().signal,
      apply: async (execution) => {
        applied.push(execution)
      },
    })

    expect(events.indexOf('start:b')).toBeGreaterThan(events.indexOf('end:a'))
    expect(result.status).toBe('passed')
    expect(result.test?.status).toBe('passed')
    expect(result.test?.command).toBe('pnpm test')
    expect(result.phase).toBeUndefined()
    expect(result.entries.map((entry) => [entry.nodeId, entry.state])).toEqual([
      ['a', 'implemented'],
      ['b', 'implemented'],
    ])
    // Every transition is pushed to the tree, including the integration phase.
    expect(applied.some((execution) => execution.phase === 'integrating')).toBe(true)
    expect(applied.some((execution) => execution.phase === 'testing')).toBe(true)
  })

  it('never exceeds maxConcurrent', async () => {
    const tree = makeTree([
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
      { id: 'c', title: 'C' },
      { id: 'd', title: 'D' },
    ])
    let active = 0
    let peak = 0
    const { nested } = fakeNested(async (call) => {
      if (call.nodeId === '<integration>') return integrationOk
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 15))
      active -= 1
      return okReport(call.nodeId)
    })
    const execution = { ...executionFor(units(tree)), maxConcurrent: 2 }
    const result = await runDesignExecution({
      execution,
      tree,
      sessionId: 's1',
      satisfied: [],
      nested,
      signal: new AbortController().signal,
      apply: async () => {},
    })
    expect(peak).toBe(2)
    expect(result.status).toBe('passed')
  })

  it('retries a failed node once, then succeeds', async () => {
    const tree = makeTree([{ id: 'a', title: 'A' }])
    const { nested, calls } = fakeNested(async (call) => {
      if (call.nodeId === '<integration>') return integrationOk
      return call.attempt === 1 ? { ok: false, error: '模型抖动' } : okReport('a')
    })
    const result = await runDesignExecution({
      execution: executionFor(units(tree)),
      tree,
      sessionId: 's1',
      satisfied: [],
      nested,
      signal: new AbortController().signal,
      apply: async () => {},
    })
    expect(calls.filter((call) => call.nodeId === 'a')).toHaveLength(2)
    expect(result.entries[0]).toMatchObject({ state: 'implemented', attempts: 2 })
    expect(result.status).toBe('passed')
  })

  it('blocks the dependents of a failed node and leaves independent branches alone', async () => {
    const tree = makeTree([
      { id: 'a', title: '坏的' },
      { id: 'b', title: '依赖坏的', dependsOn: ['a'] },
      { id: 'c', title: '独立' },
      { id: 'd', title: '传递依赖', dependsOn: ['b'] },
    ])
    const { nested, calls } = fakeNested(async (call) => {
      if (call.nodeId === '<integration>') return integrationOk
      return call.nodeId === 'a' ? { ok: false, error: '实现失败' } : okReport(call.nodeId)
    })
    const result = await runDesignExecution({
      execution: executionFor(units(tree)),
      tree,
      sessionId: 's1',
      satisfied: [],
      nested,
      signal: new AbortController().signal,
      apply: async () => {},
    })

    const state = Object.fromEntries(result.entries.map((entry) => [entry.nodeId, entry.state]))
    expect(state).toEqual({ a: 'failed', b: 'blocked', c: 'implemented', d: 'blocked' })
    expect(result.entries.find((entry) => entry.nodeId === 'a')?.attempts).toBe(2)
    expect(result.entries.find((entry) => entry.nodeId === 'b')?.note).toBe(
      '依赖「坏的」未完成，未派发',
    )
    // Blocked nodes never reach a model, and no integration round is attempted.
    expect(calls.map((call) => call.nodeId).sort()).toEqual(['a', 'a', 'c'])
    expect(result.status).toBe('failed')
    expect(result.error).toContain('没有实现')
    expect(result.test).toBeUndefined()
  })

  it('runs one integration pass and records a failing test verdict', async () => {
    const tree = makeTree([{ id: 'a', title: 'A' }])
    const { nested, calls } = fakeNested(async (call) => {
      if (call.nodeId === '<integration>') {
        return {
          ok: true,
          text: '{"ok":false,"command":"pnpm test","reason":"测试仍失败","failures":"2 failing"}',
        }
      }
      return okReport(call.nodeId)
    })
    const result = await runDesignExecution({
      execution: executionFor(units(tree)),
      tree,
      sessionId: 's1',
      satisfied: [],
      nested,
      signal: new AbortController().signal,
      testCommand: 'pnpm test',
      apply: async () => {},
    })
    expect(calls.filter((call) => call.nodeId === '<integration>')).toHaveLength(1)
    expect(result.status).toBe('failed')
    expect(result.test).toEqual({
      status: 'failed',
      command: 'pnpm test',
      summary: '测试仍失败',
    })
    expect(result.error).toBe('测试仍失败')
  })

  it('runs integration only when every leaf was implemented before', async () => {
    const tree = makeTree([{ id: 'a', title: 'A', status: 'awaiting_confirmation' }])
    const entries = units(tree)
    expect(entries).toEqual([])
    const { nested, calls } = fakeNested(async () => integrationOk)
    const result = await runDesignExecution({
      execution: executionFor(entries),
      tree,
      sessionId: 's1',
      satisfied: ['a'],
      nested,
      signal: new AbortController().signal,
      apply: async () => {},
    })
    expect(calls.map((call) => call.nodeId)).toEqual(['<integration>'])
    expect(result.status).toBe('passed')
  })

  it('stops dispatching on cancel and reports cancelled', async () => {
    const tree = makeTree([
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
    ])
    const controller = new AbortController()
    const { nested, calls } = fakeNested(async (call, signal) => {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 200)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      })
      return okReport(call.nodeId === '<integration>' ? 'x' : call.nodeId)
    })
    const run = runDesignExecution({
      execution: { ...executionFor(units(tree)), maxConcurrent: 1 },
      tree,
      sessionId: 's1',
      satisfied: [],
      nested,
      signal: controller.signal,
      apply: async () => {},
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    const result = await run

    expect(result.status).toBe('cancelled')
    expect(calls.filter((call) => call.nodeId === 'b')).toHaveLength(0)
    expect(result.entries.find((entry) => entry.nodeId === 'a')?.state).toBe('running')
  })
})
