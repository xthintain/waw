import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../events.js'
import type { StreamBlock } from '../../agent/types.js'
import { createSessionState, type SessionState } from '../session-state.js'
import { getParallelBridge } from '../../agent/parallel-bridge.js'
import { ParallelCoordinator } from './coordinator.js'
import type { RunOptions } from '../types.js'
import {
  clearSessionWorkspaces,
  getSessionWorkspace,
  localWorkspace,
  setSessionWorkspace,
} from '../../agent/session-workspace.js'

type Harness = {
  states: Map<string, SessionState>
  parent: SessionState
  coordinator: ParallelCoordinator
  events: AgentEvent[]
  blocks: Array<{ parent: SessionState; block: StreamBlock }>
  notices: string[]
  persisted: string[]
  resolvers: Map<string, () => void>
  runs: Array<{ prompt: string; opts: RunOptions }>
}

function harness(): Harness {
  const states = new Map<string, SessionState>()
  const parent = createSessionState('main-1')
  states.set(parent.id, parent)
  const events: AgentEvent[] = []
  const blocks: Array<{ parent: SessionState; block: StreamBlock }> = []
  const notices: string[] = []
  const persisted: string[] = []
  const resolvers = new Map<string, () => void>()
  const runs: Array<{ prompt: string; opts: RunOptions }> = []
  const coordinator = new ParallelCoordinator({
    states,
    emit: (event) => events.push(event),
    run: (prompt, opts) => {
      runs.push({ prompt, opts })
      const child = states.get(opts.sessionId ?? '')
      if (!child) return
      child.done = new Promise<void>((resolve) => {
        resolvers.set(child.id, resolve)
      })
    },
    cancelRun: () => undefined,
    planFor: async () => null,
    persist: (state) => {
      persisted.push(state.id)
    },
    appendBlock: (target, block) => {
      target.blocks.push(block)
      blocks.push({ parent: target, block })
    },
    notify: (_target, text) => {
      notices.push(text)
    },
    now: () => 1000,
  })
  return { states, parent, coordinator, events, blocks, notices, persisted, resolvers, runs }
}

let current: Harness | null = null
afterEach(() => {
  current?.coordinator.dispose()
  current = null
  clearSessionWorkspaces()
})

describe('ParallelCoordinator', () => {
  it("runs a child in its parent's workspace, and drops the binding with it", async () => {
    // A child has a fresh id and therefore no binding of its own; without the
    // copy it would fall back to the host's default root — another project.
    const h = harness()
    current = h
    setSessionWorkspace(h.parent.id, localWorkspace('/srv/proj'))
    const created = await h.coordinator.create(h.parent.id, 'do work')
    expect(created.ok).toBe(true)
    expect(getSessionWorkspace(created.id)).toEqual({ kind: 'local', root: '/srv/proj' })
    await h.coordinator.remove(created.id!)
    expect(getSessionWorkspace(created.id)).toBeNull()
  })

  it('rejects an unknown parent instead of creating an orphan', async () => {
    const h = harness()
    current = h
    const result = await h.coordinator.create('missing', 'do work')
    expect(result.ok).toBe(false)
    expect(h.states.size).toBe(1)
  })

  it('creates an isolated child and announces it to the parent', async () => {
    const h = harness()
    current = h
    const result = await h.coordinator.create('main-1', '修测试')
    expect(result.ok).toBe(true)
    const child = h.states.get(result.id ?? '')
    expect(child?.parentId).toBe('main-1')
    expect(child?.parallel?.title).toContain('修测试')
    expect(h.events.some((event) => event.type === 'parallel_started')).toBe(true)
    expect(h.coordinator.list('main-1')).toHaveLength(1)
  })

  it('merges only a bounded summary and the file list into the parent', async () => {
    const h = harness()
    current = h
    const result = await h.coordinator.create('main-1', '修测试')
    const childId = result.id ?? ''
    const child = h.states.get(childId)!
    child.editLedger.record('src/a.ts', 3, 1)
    child.history.push({ role: 'assistant', content: '已完成测试修复。' })
    h.coordinator.finish(childId, {
      summary: '修好了 3 个测试。',
      files: [{ path: 'src/a.ts', note: '新增断言' }],
      verification: 'pnpm test',
    })
    h.resolvers.get(childId)?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const task = h.coordinator.one(childId)
    expect(task?.status).toBe('done')
    expect(task?.summary).toBe('修好了 3 个测试。')
    expect(task?.files.map((file) => file.path)).toContain('src/a.ts')
    expect(h.blocks).toHaveLength(1)
    expect(h.blocks[0]?.block.kind).toBe('parallel')
    expect(h.notices.join('\n')).toContain('修好了 3 个测试。')
    // The parent's model history gets the notice only, never the child transcript.
    expect(h.parent.history).toHaveLength(0)
    expect(h.persisted).toContain(childId)
  })

  it('marks a provider failure as failed and never invents a summary', async () => {
    const h = harness()
    current = h
    const result = await h.coordinator.create('main-1', '会失败的任务')
    const childId = result.id ?? ''
    const child = h.states.get(childId)!
    child.history.push({ role: 'assistant', content: '这是被截断的半截输出' })
    child.runError = 'provider failed'
    h.resolvers.get(childId)?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const task = h.coordinator.one(childId)
    expect(task?.status).toBe('failed')
    expect(task?.summary).toBeUndefined()
    expect(h.notices.join('\n')).toContain('失败')
    expect(h.notices.join('\n')).not.toContain('这是被截断的半截输出')
  })

  it('runs /btw as an aside: own conversation, no coordinator, no notice', async () => {
    // `/btw` must not queue behind the main turn, but it also must not turn
    // into a work order (coordinator prompt + parallel::* tools) or push its
    // answer into the main model's context.
    const h = harness()
    current = h
    const created = await h.coordinator.create('main-1', '这个函数为什么这么写', {
      aside: true,
      model: 'gpt-4o-mini',
      baseUrl: 'http://relay/v1',
      apiKey: 'sk-test',
      wireFormat: 'openai_chat',
      title: '你好',
    })
    const childId = created.id ?? ''
    const child = h.states.get(childId)!

    expect(child.parallel?.aside).toBe(true)
    // The card is named by what the person asked, not the hidden expansion.
    expect(child.parallel?.title).toBe('旁路 · 你好')
    expect(h.runs.at(-1)).toMatchObject({ prompt: '这个函数为什么这么写' })
    expect(h.runs.at(-1)?.opts.parallel).toBeUndefined()
    // The endpoint travels with the child; inheriting only the model NAME
    // would leave it without the key on a host that has no provider row.
    expect(h.runs.at(-1)?.opts).toMatchObject({
      baseUrl: 'http://relay/v1',
      apiKey: 'sk-test',
      wireFormat: 'openai_chat',
    })

    child.history.push({ role: 'assistant', content: '因为它要兼容旧缓存。' })
    h.resolvers.get(childId)?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(h.coordinator.one(childId)?.summary).toBe('因为它要兼容旧缓存。')
    // The reader still gets the card…
    expect(h.blocks).toHaveLength(1)
    // …but the main conversation's model never sees the answer.
    expect(h.notices).toEqual([])
    expect(h.parent.history).toHaveLength(0)
  })

  it('blocks a child from writing a file another child claimed', async () => {
    const h = harness()
    current = h
    const first = await h.coordinator.create('main-1', '任务一')
    const second = await h.coordinator.create('main-1', '任务二')
    const bridge = getParallelBridge()
    expect(bridge).not.toBeNull()
    const ctx = {
      workspaceRoot: '/ws',
      signal: new AbortController().signal,
      requestId: 'req-1',
    }
    const gateA = await bridge!.beforeWrite(
      'fs::write_file',
      { path: '/ws/src/a.ts' },
      { ...ctx, sessionId: first.id },
    )
    expect(gateA.error).toBeUndefined()
    const gateB = await bridge!.beforeWrite(
      'fs::write_file',
      { path: '/ws/src/a.ts' },
      { ...ctx, sessionId: second.id },
    )
    expect(gateB.error).toContain('parallel conflict')
    gateA.release()
    gateB.release()
  })
})
