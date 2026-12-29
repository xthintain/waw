/**
 * Desktop maps TUI tool blocks → ToolCard actions. Multiple done-only (or
 * run→done) events must each become their own card — never collapse into one.
 */
import { describe, expect, it, beforeEach } from 'vitest'
import type { SessionGoal, SessionPlan } from '@waw/shared-types'
import {
  dispatchTuiAgentEvent,
  resetTuiFeedMapSeq,
  resetTuiRequestBindings,
  type TuiFeedCtx,
} from './tui-feed-map.js'
import type { Action } from '../store'
import { getPendingHitl } from './hitl-store'
import { getPluginsVersion, resetHostEvents, treeChangeState } from './host-events'
import { resetStreamBuffers, takeStream } from './stream-store'
import { resetWorkflowRuns, workflowRunStatus } from './workflow-run-store'
import { applyParallelTask, resetParallelStore } from './parallel-store'
import { readGoal } from '../slash/goal-store'
import { readPlan } from '../slash/plan-store'
import { resetSuggestions, suggestionFor } from './suggest-store'
import { resetReports, sessionReports } from './report-store'

describe('dispatchTuiAgentEvent — parallel tools', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
  })

  function collect(events: Parameters<typeof dispatchTuiAgentEvent>[0][]) {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    for (const event of events) {
      dispatchTuiAgentEvent(event, (a) => actions.push(a), ctx)
    }
    return { actions, ctx }
  }

  it('creates one ToolCard per done-only tool (legacy kernel shape)', () => {
    const { actions } = collect([
      {
        type: 'block',
        block: { kind: 'tool', name: 'misc::echo', status: 'done', intent: 'echo', output: 'hi' },
      },
      {
        type: 'block',
        block: { kind: 'tool', name: 'misc::calc', status: 'done', intent: 'calc', output: '2' },
      },
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'fs::stat_path',
          status: 'done',
          intent: 'stat',
          output: '{}',
        },
      },
    ])
    const tools = actions.filter((a) => a.type === 'tool')
    expect(tools).toHaveLength(3)
    expect(tools.map((a) => (a.type === 'tool' ? a.tool.name : ''))).toEqual([
      'misc::echo',
      'misc::calc',
      'fs::stat_path',
    ])
  })

  it('carries hook reports onto the card, done-only and run→done alike', () => {
    const hooks = [
      {
        pluginId: 'hook:syntax-guard',
        name: 'SyntaxGuard',
        status: 'pass' as const,
        inject: false,
        summary: '语法检查通过',
      },
      {
        pluginId: 'hook:line-count-guard',
        name: 'LineCountGuard',
        status: 'fail' as const,
        inject: true,
        summary: '超过 800 行',
        detail: 'line-count-guard: 912 lines',
      },
    ]
    const doneOnly = collect([
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'fs::write_file',
          status: 'done',
          intent: '写入',
          output: 'ok',
          hooks,
        },
      },
    ])
    const card = doneOnly.actions.find((a) => a.type === 'tool')
    expect(card && card.type === 'tool' ? card.tool.hooks : undefined).toEqual(hooks)

    const paired = collect([
      {
        type: 'block',
        block: { kind: 'tool', name: 'fs::write_file', status: 'run', intent: '写入' },
      },
      {
        type: 'block',
        block: { kind: 'tool', name: 'fs::write_file', status: 'done', output: 'ok', hooks },
      },
    ])
    const result = paired.actions.find((a) => a.type === 'tool-result')
    expect(result && result.type === 'tool-result' ? result.hooks : undefined).toEqual(hooks)
  })

  it('carries the round’s reasoning onto the card as the think beat', () => {
    const doneOnly = collect([
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'fs::write_file',
          status: 'done',
          intent: '写入',
          output: 'ok',
          thinking: '先读 store，再改卡片',
          thinkingMs: 2400,
        },
      },
    ])
    const card = doneOnly.actions.find((a) => a.type === 'tool')
    expect(card && card.type === 'tool' ? card.tool : null).toMatchObject({
      thinking: '先读 store，再改卡片',
      thinkingMs: 2400,
    })

    // A call without reasoning must not invent one.
    const plain = collect([
      { type: 'block', block: { kind: 'tool', name: 'fs::stat_path', status: 'done' } },
    ])
    const plainCard = plain.actions.find((a) => a.type === 'tool')
    expect(plainCard && plainCard.type === 'tool' ? plainCard.tool.thinking : 'x').toBeUndefined()
  })

  it('routes compaction meta to assistant-compact-note', () => {
    const { actions } = collect([
      {
        type: 'block',
        block: {
          kind: 'meta',
          text: '已压缩 3 条工具结果 · 上下文 85k → 80k tokens（上限 100k，阈值 85%）',
        },
      },
    ])
    expect(actions.some((a) => a.type === 'assistant-compact-note')).toBe(true)
    expect(actions.some((a) => a.type === 'assistant-text-append')).toBe(false)
  })

  it('renames the conversation that the title tool named', () => {
    const { actions } = collect([
      { type: 'session_updated', sessionId: 's1', title: '排查模型切换' },
    ])
    expect(actions).toContainEqual({
      type: 'rename-session',
      id: 's1',
      title: '排查模型切换',
    })
  })

  it('matches run→done by name without collapsing siblings', () => {
    const { actions, ctx } = collect([
      {
        type: 'block',
        block: { kind: 'tool', name: 'misc::echo', status: 'run', intent: 'echo' },
      },
      {
        type: 'block',
        block: { kind: 'tool', name: 'misc::calc', status: 'run', intent: 'calc' },
      },
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'misc::echo',
          status: 'done',
          intent: 'echo',
          output: 'hi',
        },
      },
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'misc::calc',
          status: 'done',
          intent: 'calc',
          output: '2',
        },
      },
    ])
    const started = actions.filter((a) => a.type === 'tool')
    const results = actions.filter((a) => a.type === 'tool-result')
    expect(started).toHaveLength(2)
    expect(results).toHaveLength(2)
    expect(results.map((a) => (a.type === 'tool-result' ? a.result : ''))).toEqual(['hi', '2'])
    expect(ctx.pendingTools).toHaveLength(0)
  })
})

describe('dispatchTuiAgentEvent — context stats', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
  })

  it('forwards host context_stats with the session it belongs to', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 'fallback', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'context_stats',
        sessionId: 'session-a',
        usedTokens: 92_000,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: true,
        compressing: false,
        enabled: true,
        reason: 'summary-ready',
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions).toContainEqual({
      type: 'context-stats',
      sessionId: 'session-a',
      stats: {
        usedTokens: 92_000,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: true,
        compressing: false,
        enabled: true,
        reason: 'summary-ready',
      },
    })
  })

  it('ignores a measured count that cannot be this prompt', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'context_stats',
        usedTokens: 2409,
        limitTokens: 500_000,
        thresholdTokens: 425_000,
        compressed: false,
        measured: true,
        estimatedTokens: 224_541,
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions.some((action) => action.type === 'context-stats')).toBe(false)
  })

  it('treats metaKind=compaction as a compact note without the legacy regex', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'block',
        block: { kind: 'meta', metaKind: 'compaction', text: '已达 90% 硬上限，已同步压缩' },
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions.some((a) => a.type === 'assistant-compact-note')).toBe(true)
    expect(actions.some((a) => a.type === 'assistant-text-append')).toBe(false)
  })

  it('routes the edit tally to the change card, not a （提示） paragraph', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'block',
        block: {
          kind: 'meta',
          metaKind: 'file-edits',
          text: '改动文件：\n  src/a.ts  +12 -3',
          files: [{ path: 'src/a.ts', added: 12, removed: 3 }],
        },
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions).toContainEqual({
      type: 'file-edits',
      sessionId: 's1',
      files: [{ path: 'src/a.ts', added: 12, removed: 3 }],
    })
    expect(actions.some((a) => a.type === 'assistant-text-append')).toBe(false)
  })

  it('rebuilds the card from an old transcript that only has the text list', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'block',
        block: {
          kind: 'meta',
          text: '改动文件：\n  quiz/test bar.py  +254 -0\n  src/b.ts  +5 -3',
        },
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions).toContainEqual({
      type: 'file-edits',
      sessionId: 's1',
      files: [
        { path: 'quiz/test bar.py', added: 254, removed: 0 },
        { path: 'src/b.ts', added: 5, removed: 3 },
      ],
    })
    expect(actions.some((a) => a.type === 'assistant-text-append')).toBe(false)
  })
})

describe('dispatchTuiAgentEvent — session isolation', () => {
  it('writes a background run’s blocks into its own session, not the active one', () => {
    const actions: Action[] = []
    const buckets = new Map([
      ['active', []],
      ['lab', []],
    ])
    const ctx: TuiFeedCtx = {
      sessionId: 'active',
      pendingTools: buckets.get('active')!,
      pendingBySession: buckets as Map<string, { id: string; name: string }[]>,
    }
    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'lab',
        block: { kind: 'tool', name: 'shell::exec', status: 'run', intent: 'scan' },
      },
      (action) => actions.push(action),
      ctx,
    )
    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'lab',
        block: { kind: 'tool', name: 'shell::exec', status: 'done', output: 'ok' },
      },
      (action) => actions.push(action),
      ctx,
    )
    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'lab',
        block: { kind: 'text', text: 'remote output' },
      },
      (action) => actions.push(action),
      ctx,
    )

    expect(actions.find((a) => a.type === 'tool')).toMatchObject({ sessionId: 'lab' })
    expect(actions.find((a) => a.type === 'tool-result')).toMatchObject({ sessionId: 'lab' })
    // Text deltas live in the per-session stream buffer, not the reducer; the
    // buffer is what a commit takes (synchronous, pre-flush).
    expect(takeStream('lab')?.text).toBe('remote output')
    expect(actions.some((a) => a.type === 'assistant-text-append')).toBe(false)
    // Phase is ambient UI: a background run must not relabel the active session.
    expect(actions.some((a) => a.type === 'run-phase')).toBe(false)
    expect(buckets.get('lab')).toHaveLength(0)
    expect(buckets.get('active')).toHaveLength(0)
  })

  it('keeps a background run’s metrics on its own conversation', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 'active', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'metrics',
        sessionId: 'lab',
        metrics: { ctxUsed: 42_000, ctxCap: 200_000 },
      },
      (action) => actions.push(action),
      ctx,
    )

    // Unlike the phase banner, the meter is not gated: the run keeps filling
    // its own conversation's numbers while another chat is on screen.
    expect(actions).toContainEqual({
      type: 'usage-metrics',
      sessionId: 'lab',
      ctxUsed: 42_000,
      ctxCap: 200_000,
    })
    expect(actions.some((a) => a.type === 'run-phase')).toBe(false)
  })

  it('resolves metrics without sessionId through the request binding', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 'active', pendingTools: [] }
    dispatchTuiAgentEvent(
      { type: 'state', state: 'run', requestId: 'run-9', sessionId: 'lab' },
      (action) => actions.push(action),
      ctx,
    )
    dispatchTuiAgentEvent(
      { type: 'metrics', requestId: 'run-9', metrics: { ctxUsed: 1_000 } },
      (action) => actions.push(action),
      ctx,
    )

    expect(actions.find((a) => a.type === 'usage-metrics')).toMatchObject({
      sessionId: 'lab',
      ctxUsed: 1_000,
    })
  })

  it('marks the session that owns the run, so its sidebar card can show it', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 'active', pendingTools: [] }
    dispatchTuiAgentEvent(
      { type: 'state', state: 'run', sessionId: 'lab', requestId: 'run-2' },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions).toContainEqual({ type: 'running', running: true, sessionId: 'lab' })
  })

  it('binds requestId → session exactly like the web agent', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 'active', pendingTools: [] }
    dispatchTuiAgentEvent(
      { type: 'state', state: 'run', requestId: 'run-1', sessionId: 'lab' },
      (action) => actions.push(action),
      ctx,
    )
    // Later events may omit sessionId; the binding must still route them —
    // here into lab's stream buffer, not the active conversation's.
    dispatchTuiAgentEvent(
      {
        type: 'block',
        requestId: 'run-1',
        block: { kind: 'text', text: 'from lab' },
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(takeStream('lab')?.text).toBe('from lab')
    expect(takeStream('active')).toBeNull()
  })
})

/** The lifecycle half of `AgentStreamEvent` — same names, SSE transport. */
describe('dispatchTuiAgentEvent — run lifecycle', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetHostEvents()
    resetWorkflowRuns()
    resetStreamBuffers()
  })

  function collect(events: Parameters<typeof dispatchTuiAgentEvent>[0][]) {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    for (const event of events) {
      dispatchTuiAgentEvent(event, (a) => actions.push(a), ctx)
    }
    return { actions, ctx }
  }

  function types(actions: Action[]): string[] {
    return actions.map((a) => a.type)
  }

  it('starts the clock from the host’s startedAt, not from arrival time', () => {
    const { actions } = collect([
      { type: 'run_started', sessionId: 's1', startedAt: '2026-10-27T08:00:00.000Z' },
    ])
    expect(actions).toContainEqual({
      type: 'running',
      running: true,
      sessionId: 's1',
      startedAt: Date.parse('2026-10-27T08:00:00.000Z'),
    })
  })

  it('run_timing records the authoritative wall clock and parses valid endedAt', () => {
    const { actions } = collect([{ type: 'run_timing', sessionId: 's1', elapsedMs: 4321 }])
    expect(actions).toContainEqual({ type: 'run-timing', sessionId: 's1', elapsedMs: 4321 })

    const iso = '2026-12-29T07:00:00.000Z'
    const withEnd = collect([
      { type: 'run_timing', sessionId: 's1', elapsedMs: 5000, endedAt: iso },
      { type: 'run_timing', sessionId: 's1', elapsedMs: 6000, endedAt: 'invalid-date' },
    ])
    expect(withEnd.actions).toEqual([
      { type: 'run-timing', sessionId: 's1', elapsedMs: 5000, endedAt: Date.parse(iso) },
      { type: 'run-timing', sessionId: 's1', elapsedMs: 6000 },
    ])
  })

  it('stamps startedAt only on live running tool cards', () => {
    const before = Date.now()
    const { actions } = collect([
      { type: 'block', block: { kind: 'tool', name: 'fs::read_file', status: 'run' } },
      { type: 'block', block: { kind: 'tool', name: 'fs::stat_path', status: 'done' } },
    ])
    const after = Date.now()
    const tools = actions.filter((a) => a.type === 'tool')
    expect(tools).toHaveLength(2)
    const runTool = tools[0]?.type === 'tool' ? tools[0].tool : null
    const doneTool = tools[1]?.type === 'tool' ? tools[1].tool : null
    expect(runTool?.startedAt).toBeGreaterThanOrEqual(before)
    expect(runTool?.startedAt).toBeLessThanOrEqual(after)
    expect(doneTool?.startedAt).toBeUndefined()
  })

  it('run_ended settles the run and records its outcome', () => {
    const { actions } = collect([
      { type: 'state', state: 'run', sessionId: 's1', requestId: 'r1' },
      { type: 'run_ended', sessionId: 's1', requestId: 'r1', outcome: 'done' },
    ])
    expect(actions).toContainEqual({ type: 'run-outcome', sessionId: 's1', outcome: 'done' })
    expect(types(actions)).toContain('thinking-finish')
    expect(actions).toContainEqual({ type: 'running', running: false, sessionId: 's1' })
  })

  it('interrupted appends the web marker and marks the outcome', () => {
    const { actions } = collect([
      { type: 'interrupted', sessionId: 's1', requestId: 'r1', reason: 'user_interrupt' },
    ])
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'notice-upsert',
        sessionId: 's1',
        notice: expect.objectContaining({
          kind: 'run-interrupted',
          data: expect.objectContaining({ reason: 'user_interrupt' }),
        }),
      }),
    )
    expect(actions).toContainEqual({
      type: 'run-outcome',
      sessionId: 's1',
      outcome: 'interrupted',
    })
    expect(actions).toContainEqual({ type: 'running', running: false, sessionId: 's1' })
  })

  it('error appends the web error line and marks the run failed', () => {
    const { actions } = collect([
      { type: 'error', sessionId: 's1', requestId: 'r1', message: 'boom' },
    ])
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'notice-upsert',
        sessionId: 's1',
        notice: expect.objectContaining({
          kind: 'llm-error',
          severity: 'error',
          data: expect.objectContaining({ error: 'boom' }),
        }),
      }),
    )
    expect(actions).toContainEqual({ type: 'run-outcome', sessionId: 's1', outcome: 'error' })
    expect(actions).toContainEqual({ type: 'running', running: false, sessionId: 's1' })
  })

  it('queued needs no UI, exactly like the web handler', () => {
    const { actions } = collect([{ type: 'queued', sessionId: 's1', seq: 1, text: 'next' }])
    expect(actions).toEqual([])
  })

  it('hitl_resolved closes the pending dialog from another viewer', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      { type: 'hitl', sessionId: 's1', id: 'h1', prompt: 'run it?' },
      (a) => actions.push(a),
      ctx,
    )
    expect(getPendingHitl()?.id).toBe('h1')
    dispatchTuiAgentEvent(
      { type: 'hitl_resolved', sessionId: 's1', id: 'h1', callId: 'c1' },
      (a) => actions.push(a),
      ctx,
    )
    expect(getPendingHitl()).toBeNull()
  })

  it('syncs goal and plan per conversation, not into the visible one', () => {
    const goal: SessionGoal = {
      objective: 'ship it',
      status: 'active',
      startedAt: '2026-10-27T08:00:00.000Z',
      updatedAt: '2026-10-27T08:01:00.000Z',
      tokensUsed: 10,
      timeUsedSeconds: 60,
      iterationCount: 1,
    }
    const plan: SessionPlan = {
      id: 'plan-1',
      sessionId: 'lab',
      kind: 'feature',
      title: 'Align panels',
      objective: 'same events everywhere',
      status: 'active',
      todos: [],
      planDir: '.waw/plans/plan-1',
      createdAt: '2026-10-27T08:00:00.000Z',
      updatedAt: '2026-10-27T08:01:00.000Z',
    }
    collect([
      { type: 'goal_updated', sessionId: 'lab', goal },
      { type: 'plan_updated', sessionId: 'lab', plan },
    ])
    expect(readGoal('lab')?.objective).toBe('ship it')
    expect(readPlan('lab')?.title).toBe('Align panels')
    // The shell was looking at `s1`; nothing leaked into it.
    expect(readGoal('s1')).toBeNull()
    expect(readPlan('s1')).toBeNull()
  })

  it('goal_iteration keeps the same bubble on screen', () => {
    const { actions } = collect([{ type: 'goal_iteration', sessionId: 's1', iteration: 2 }])
    expect(actions).toEqual([])
  })

  it('plugins_updated bumps the roster version panels subscribe to', () => {
    const before = getPluginsVersion()
    collect([{ type: 'plugins_updated', sessionId: 's1', ts: 1 }])
    expect(getPluginsVersion()).toBe(before + 1)
  })

  it('workflow_run_updated records the pushed terminal status', () => {
    collect([{ type: 'workflow_run_updated', sessionId: 's1', runId: 'wf-1', status: 'completed' }])
    expect(workflowRunStatus('wf-1')).toBe('completed')
  })
})

describe('dispatchTuiAgentEvent — apply-patch diffs', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
  })

  const PATCH = ['--- a/x.ts', '+++ b/x.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')

  function collect(events: Parameters<typeof dispatchTuiAgentEvent>[0][]) {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    for (const event of events) {
      dispatchTuiAgentEvent(event, (a) => actions.push(a), ctx)
    }
    return { actions }
  }

  it('puts the patch on the running card', () => {
    const { actions } = collect([
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'cmd::apply_patch',
          status: 'run',
          intent: '修改',
          diff: PATCH,
        },
      },
    ])
    const card = actions.find((a) => a.type === 'tool')
    expect(card && card.type === 'tool' ? card.tool : null).toMatchObject({ diff: PATCH })
  })

  it('puts the patch on a done-only card, with its truncation flag', () => {
    const { actions } = collect([
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'fs::apply_patch',
          status: 'done',
          intent: '修改',
          diff: PATCH,
          diffTruncated: true,
        },
      },
    ])
    const card = actions.find((a) => a.type === 'tool')
    expect(card && card.type === 'tool' ? card.tool : null).toMatchObject({
      diff: PATCH,
      diffTruncated: true,
    })
  })

  it('hands the patch to tool-result when a run block is completed', () => {
    const { actions } = collect([
      {
        type: 'block',
        block: { kind: 'tool', name: 'cmd::apply_patch', status: 'run', intent: '修改' },
      },
      {
        type: 'block',
        block: {
          kind: 'tool',
          name: 'cmd::apply_patch',
          status: 'done',
          intent: '修改',
          output: 'updated x.ts',
          diff: PATCH,
        },
      },
    ])
    const result = actions.find((a) => a.type === 'tool-result')
    expect(result && result.type === 'tool-result' ? result : null).toMatchObject({ diff: PATCH })
  })

  it('adds no diff key to calls that carry no patch', () => {
    const { actions } = collect([
      { type: 'block', block: { kind: 'tool', name: 'shell::exec', status: 'done', intent: 'ls' } },
    ])
    const card = actions.find((a) => a.type === 'tool')
    expect(card && card.type === 'tool' ? 'diff' in card.tool : true).toBe(false)
  })
})

describe('dispatchTuiAgentEvent — host restart', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
  })

  it('retires every run slot a dead host left behind', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      { type: 'host_restarted', previous: '42-1700' },
      (a) => actions.push(a),
      ctx,
    )
    expect(actions).toEqual([{ type: 'host-restart' }])
  })

  it('pairs overlapping calls of one tool by callId, not by name', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    const send = (event: Parameters<typeof dispatchTuiAgentEvent>[0]) =>
      dispatchTuiAgentEvent(event, (a) => actions.push(a), ctx)
    send({
      type: 'block',
      block: { kind: 'tool', name: 'shell::exec', status: 'run', callId: 'c1' },
    })
    send({
      type: 'block',
      block: { kind: 'tool', name: 'shell::exec', status: 'run', callId: 'c2' },
    })
    const runs = actions.filter((a) => a.type === 'tool')
    expect(runs).toHaveLength(2)
    const [firstId, secondId] = runs.map((a) => (a.type === 'tool' ? a.tool.id : ''))

    send({
      type: 'block',
      block: { kind: 'tool', name: 'shell::exec', status: 'done', callId: 'c2', output: 'two' },
    })
    send({
      type: 'block',
      block: { kind: 'tool', name: 'shell::exec', status: 'done', callId: 'c1', output: 'one' },
    })
    const results = actions.filter((a) => a.type === 'tool-result')
    expect(results.map((a) => (a.type === 'tool-result' ? a.id : ''))).toEqual([secondId, firstId])
    expect(ctx.pendingTools).toHaveLength(0)
  })

  it('is handled even while a parallel child is in view', () => {
    applyParallelTask({
      id: 'child-1',
      parentId: 's1',
      title: '并行 · x',
      prompt: 'x',
      status: 'running',
      createdAt: 1,
      startedAt: 1,
      files: [],
      conflicts: [],
      locks: [],
      summarySource: 'none',
    })
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 'child-1', pendingTools: [] }
    dispatchTuiAgentEvent({ type: 'host_restarted' }, (a) => actions.push(a), ctx)
    expect(actions).toEqual([{ type: 'host-restart' }])
    resetParallelStore()
  })

  it('clears pending tool pairings and forwards disconnected session IDs on host_restarted', () => {
    const actions: Action[] = []
    const bySession = new Map([['s2', [{ id: 't2', name: 'shell::exec', callId: 'c2' }]]])
    const ctx: TuiFeedCtx = {
      sessionId: 's1',
      pendingTools: [{ id: 't1', name: 'host::restart', callId: 'c1' }],
      pendingBySession: bySession,
      takeDisconnectedRunSessions: () => ['s1'],
    }
    dispatchTuiAgentEvent(
      { type: 'host_restarted', previous: 'old-1' },
      (a) => actions.push(a),
      ctx,
    )
    expect(ctx.pendingTools).toEqual([])
    expect(bySession.size).toBe(0)
    expect(actions).toEqual([{ type: 'host-restart', sessionIds: ['s1'] }])
  })
})

describe('dispatchTuiAgentEvent — progress blocks', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
    resetReports()
  })

  function collect(events: Parameters<typeof dispatchTuiAgentEvent>[0][], sessionId = 's1') {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId, pendingTools: [] }
    for (const event of events) {
      dispatchTuiAgentEvent(event, (a) => actions.push(a), ctx)
    }
    return actions
  }

  const block = {
    id: 'build',
    title: '构建',
    status: 'running' as const,
    createdAt: 1,
    updatedAt: 2,
  }

  it('takes the conversation from the frame when the block has none', () => {
    // The connect snapshot reads blocks out of a per-session file, so the block
    // itself is anonymous; the frame says whose it is.
    const actions = collect([{ type: 'report_updated', sessionId: 's2', report: block }])
    expect(sessionReports('s2').map((report) => report.id)).toEqual(['build'])
    expect(actions).toContainEqual({ type: 'report-open', sessionId: 's2' })
  })

  it('keeps a live block addressed to its own conversation', () => {
    const actions = collect([
      { type: 'report_updated', sessionId: 's2', report: { ...block, sessionId: 's2' } },
    ])
    expect(sessionReports('s2')).toHaveLength(1)
    expect(actions).toContainEqual({ type: 'report-open', sessionId: 's2' })
  })
})

describe('dispatchTuiAgentEvent — end-of-turn suggestions', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
    resetSuggestions()
  })

  function collect(events: Parameters<typeof dispatchTuiAgentEvent>[0][], sessionId = 's1') {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId, pendingTools: [] }
    for (const event of events) {
      dispatchTuiAgentEvent(event, (a) => actions.push(a), ctx)
    }
    return actions
  }

  const options = [
    { value: '发布', label: '发布' },
    { value: '不发布', label: '不发布' },
  ]

  it('stores the frame for its own conversation, even while another is open', () => {
    collect([{ type: 'suggestions', sessionId: 's2', suggestion: { options, updatedAt: 1 } }])
    expect(suggestionFor('s2')?.options[0]?.value).toBe('发布')
    expect(suggestionFor('s1')).toBeNull()
  })

  it('clears the slot when the host says it is stale', () => {
    collect([{ type: 'suggestions', sessionId: 's1', suggestion: { options, updatedAt: 1 } }])
    expect(suggestionFor('s1')).not.toBeNull()
    collect([{ type: 'suggestions', sessionId: 's1', suggestion: null }])
    expect(suggestionFor('s1')).toBeNull()
  })

  it('leaves the slot alone on run_started (a fresh client replays old ones)', () => {
    // A client that connects without a cursor replays the ring from the start,
    // so an old run_started lands AFTER the connect snapshot restored the
    // options. Only the host's explicit null may retire them.
    collect([{ type: 'suggestions', sessionId: 's1', suggestion: { options, updatedAt: 1 } }])
    collect([{ type: 'run_started', sessionId: 's1', startedAt: '2026-01-01T00:00:00.000Z' }])
    expect(suggestionFor('s1')).not.toBeNull()
  })
})

describe('dispatchTuiAgentEvent — Git-driven tree changes', () => {
  it('forwards a watcher import as a tree change signal', () => {
    resetHostEvents()
    dispatchTuiAgentEvent(
      { type: 'tree_changed', root: '/p', nodeId: 'git:abc', reason: 'git' },
      () => undefined,
      { sessionId: 's1', pendingTools: [] },
    )
    expect(treeChangeState().signal).toEqual({
      root: '/p',
      nodeId: 'git:abc',
      reason: 'git',
    })
  })
})

describe('dispatchTuiAgentEvent — legacy retry notices', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
    resetStreamBuffers()
  })

  function retryMeta(text: string) {
    return { type: 'block' as const, block: { kind: 'meta' as const, text } }
  }

  it('merges consecutive legacy retry meta onto one key and resets on other meta', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    const send = (event: Parameters<typeof dispatchTuiAgentEvent>[0]) =>
      dispatchTuiAgentEvent(event, (action) => actions.push(action), ctx)

    send(retryMeta('模型请求中断（Error: reset），3s 后进行第 1/5 次重试'))
    send(retryMeta('模型请求中断（Error: socket），3s 后进行第 2/5 次重试'))
    send(retryMeta('模块集未替换：bad module'))
    send(retryMeta('模型请求中断（Error: timeout），3s 后进行第 3/5 次重试'))

    const notices = actions.flatMap((action) =>
      action.type === 'notice-upsert' ? [action.notice] : [],
    )
    const retries = notices.filter((notice) => notice.kind === 'llm-retry')
    expect(retries).toHaveLength(3)
    expect(retries[0]?.key).toBeTruthy()
    expect(retries[1]?.key).toBe(retries[0]?.key)
    expect(retries[2]?.key).not.toBe(retries[0]?.key)
    expect(retries[1]?.data?.attempt).toBe(2)
  })
})
