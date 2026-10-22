/**
 * Desktop maps TUI tool blocks → ToolCard actions. Multiple done-only (or
 * run→done) events must each become their own card — never collapse into one.
 */
import { describe, expect, it, beforeEach } from 'vitest'
import {
  dispatchTuiAgentEvent,
  resetTuiFeedMapSeq,
  resetTuiRequestBindings,
  type TuiFeedCtx,
} from './tui-feed-map.js'
import type { Action } from '../store'

describe('dispatchTuiAgentEvent — parallel tools', () => {
  beforeEach(() => {
    resetTuiFeedMapSeq()
    resetTuiRequestBindings()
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
      },
    })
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
    expect(actions.find((a) => a.type === 'assistant-text-append')).toMatchObject({
      sessionId: 'lab',
    })
    // Phase is ambient UI: a background run must not relabel the active session.
    expect(actions.some((a) => a.type === 'run-phase')).toBe(false)
    expect(buckets.get('lab')).toHaveLength(0)
    expect(buckets.get('active')).toHaveLength(0)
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
    // Later events may omit sessionId; the binding must still route them.
    dispatchTuiAgentEvent(
      {
        type: 'block',
        requestId: 'run-1',
        block: { kind: 'text', text: 'from lab' },
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions.find((a) => a.type === 'assistant-text-append')).toMatchObject({
      sessionId: 'lab',
    })
  })
})
