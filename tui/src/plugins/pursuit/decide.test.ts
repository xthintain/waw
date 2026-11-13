import { describe, expect, it } from 'vitest'
import {
  buildGoalAuditPrompt,
  buildGoalClarifyPrompt,
  buildPlanContinuationPrompt,
  currentMustTodo,
  decidePursuit,
  GOAL_CONTINUE_NUDGE,
  MAX_PLAN_ITERATIONS,
  mustCompleteAllDone,
} from './decide.js'
import { MAX_CLOSE_REMINDERS } from '@waw/plan-core'
import type { Goal } from '../goal/store.js'
import type { Plan, PlanTodo } from '../plan/store.js'
import { PLAN_TOOL_NAMES } from '../plan/tools.js'

const NOW = '2026-10-27T00:00:00.000Z'

function goal(patch: Partial<Goal> = {}): Goal {
  return {
    objective: '把对齐做完',
    status: 'active',
    startedAt: NOW,
    updatedAt: NOW,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    iterationCount: 0,
    ...patch,
  }
}

function todo(id: string, order: number, status: PlanTodo['status'] = 'pending'): PlanTodo {
  return {
    id,
    order,
    title: `事项 ${id}`,
    mustComplete: true,
    status,
    scaffoldStep: 'step',
    detailAnchor: `anchor-${id}`,
  }
}

function plan(todos: PlanTodo[], patch: Partial<Plan> = {}): Plan {
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: '对齐',
    objective: '把 TUI 对齐到 web',
    status: 'active',
    todos,
    planDir: '.waw/plans/p1',
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  }
}

describe('plan helpers mirror the web runtime', () => {
  it('prefers the in-progress must-do, then the first pending one', () => {
    expect(currentMustTodo(plan([todo('a', 1), todo('b', 2, 'in_progress')]))?.id).toBe('b')
    expect(currentMustTodo(plan([todo('a', 1), todo('b', 2)]))?.id).toBe('a')
  })

  it('ignores optional items when deciding whether the plan is done', () => {
    const optional: PlanTodo = { ...todo('opt', 2), mustComplete: false }
    expect(mustCompleteAllDone([todo('a', 1, 'completed'), optional])).toBe(true)
    expect(mustCompleteAllDone([todo('a', 1, 'skipped')])).toBe(true)
    expect(mustCompleteAllDone([todo('a', 1, 'pending')])).toBe(false)
    expect(mustCompleteAllDone([])).toBe(true)
  })
})

describe('goal pursuit', () => {
  it('asks for an audit first, then alternates with the continue nudge', () => {
    const first = decidePursuit({ goal: goal(), plan: null, iteration: 0, roundToolCalls: 0 })
    expect(first.kind).toBe('goal')
    if (first.kind !== 'goal') return
    expect(first.goal.pursuitPhase).toBe('audit')
    expect(first.goal.iterationCount).toBe(1)
    expect(first.prompt).toBe(buildGoalAuditPrompt(first.goal))
    expect(first.prompt).toContain('cmd::goal::update status=complete')

    const second = decidePursuit({
      goal: goal({ pursuitPhase: 'audit', iterationCount: 1 }),
      plan: null,
      iteration: 1,
      roundToolCalls: 0,
    })
    expect(second.kind).toBe('goal')
    if (second.kind !== 'goal') return
    expect(second.goal.pursuitPhase).toBe('continue')
    expect(second.prompt).toBe(GOAL_CONTINUE_NUDGE)
  })

  it('never pauses an active goal for taking too many rounds', () => {
    // The goal is one objective: it runs until complete, or until the person
    // pauses/clears it. A long task must not turn into “异常暂停” because of an
    // arbitrary iteration count.
    for (const iteration of [0, 30, 500, 5000]) {
      const step = decidePursuit({
        goal: goal({ iterationCount: iteration }),
        plan: null,
        iteration,
        roundToolCalls: 0,
      })
      expect(step.kind).toBe('goal')
    }
  })

  it('keeps the human channel in the parent, never the subagent', () => {
    const prompt = buildGoalClarifyPrompt('把事情做完')
    // misc::ask_human is disabled in a nested run, so ordering the subagent to
    // ask the user made the delegated clarify step impossible.
    expect(prompt).toContain('misc::ask_human 在子代理中不可用')
    expect(prompt).toContain('由你在主对话调用 misc::ask_human')
  })

  it('does not pursue a goal that is not active', () => {
    for (const status of ['clarifying', 'awaiting_confirm', 'paused', 'complete'] as const) {
      const step = decidePursuit({
        goal: goal({ status }),
        plan: null,
        iteration: 0,
        roundToolCalls: 0,
      })
      expect(step.kind).toBe('stop')
    }
  })

  it('takes precedence over an open plan', () => {
    const step = decidePursuit({
      goal: goal(),
      plan: plan([todo('a', 1)]),
      iteration: 0,
      roundToolCalls: 0,
    })
    expect(step.kind).toBe('goal')
  })
})

describe('plan pursuit', () => {
  it('nudges the current must-do and reports progress', () => {
    const p = plan([todo('a', 1, 'completed'), todo('b', 2)])
    const step = decidePursuit({ goal: null, plan: p, iteration: 0, roundToolCalls: 0 })
    expect(step.kind).toBe('plan')
    if (step.kind !== 'plan') return
    expect(step.prompt).toBe(buildPlanContinuationPrompt(p))
    expect(step.prompt).toContain('事项 b')
    expect(step.prompt).toContain('Progress: 1/2')
    expect(step.prompt).toContain('cmd::plan::update_todo')
  })

  it('names the current stage and the one book to read for it', () => {
    const p = plan([
      { ...todo('a', 1, 'in_progress'), scaffoldStep: 'implement', stage: 'implement' },
    ])
    const prompt = buildPlanContinuationPrompt(p)
    expect(prompt).toContain('stage="implement"')
    expect(prompt).toContain('"waw-stage-implement"')
  })

  it('points a spec todo at the capability tool instead of skill::read', () => {
    const p = plan([{ ...todo('a', 1, 'in_progress'), scaffoldStep: 'specify', stage: 'locate' }])
    const prompt = buildPlanContinuationPrompt(p)
    expect(prompt).toContain('spec::specify')
    expect(prompt).not.toContain('skill::read with id "waw-spec-specify"')
  })

  it('derives the stage for a todo written before the field existed', () => {
    const p = plan([{ ...todo('a', 1, 'in_progress'), scaffoldStep: 'fix' }])
    const prompt = buildPlanContinuationPrompt(p)
    expect(prompt).toContain('stage="implement"')
    expect(prompt).toContain('"waw-stage-implement"')
  })

  it('only names plan tools that actually exist', () => {
    // An unprefixed `plan_update_todo` here reads as an instruction and does
    // nothing: the executor has no alias resolution. Check the prompt against the
    // registry's own list instead of trusting the string.
    const prompt = buildPlanContinuationPrompt(plan([todo('a', 1, 'in_progress')]))
    const named = [...prompt.matchAll(/cmd::plan::\w+/g)].map((m) => m[0])
    expect(named.length).toBeGreaterThan(0)
    for (const name of named) expect(PLAN_TOOL_NAMES).toContain(name)
  })

  it('asks for the explicit close when every must-complete item is closed', () => {
    // Closing the last item does not end the plan: the plan stays active until
    // `cmd::plan::update status=done`, so the loop's remaining step is to say so.
    const step = decidePursuit({
      goal: null,
      plan: plan([todo('a', 1, 'completed')]),
      iteration: 0,
      roundToolCalls: 0,
    })
    expect(step.kind).toBe('plan_close')
    if (step.kind !== 'plan_close') return
    expect(step.prompt).toContain('cmd::plan::update')
    expect(step.prompt).toContain('Progress: 1/1')
  })

  it('stops reminding once the close reminder cap is spent', () => {
    for (let iteration = 0; iteration < MAX_CLOSE_REMINDERS; iteration++) {
      const step = decidePursuit({
        goal: null,
        plan: plan([todo('a', 1, 'completed')]),
        iteration,
        roundToolCalls: 0,
      })
      expect(step.kind).toBe('plan_close')
    }
    const step = decidePursuit({
      goal: null,
      plan: plan([todo('a', 1, 'completed')]),
      iteration: MAX_CLOSE_REMINDERS,
      roundToolCalls: 0,
    })
    expect(step.kind).toBe('stop')
  })

  it('stops when the plan is not active', () => {
    for (const status of ['paused', 'done', 'cleared'] as const) {
      const step = decidePursuit({
        goal: null,
        plan: plan([todo('a', 1)], { status }),
        iteration: 0,
        roundToolCalls: 1,
      })
      expect(step.kind).toBe('stop')
    }
  })

  it('corrects one prose-only round, then stops on a second', () => {
    const p = plan([todo('a', 1)])
    const working = decidePursuit({ goal: null, plan: p, iteration: 3, roundToolCalls: 2 })
    expect(working.kind).toBe('plan')
    const retry = decidePursuit({ goal: null, plan: p, iteration: 3, roundToolCalls: 0 })
    expect(retry.kind).toBe('plan')
    expect(retry.kind === 'plan' && retry.retry).toBe(true)
    expect(retry.kind === 'plan' && retry.prompt).toContain('MUST emit a tool call')
    const idle = decidePursuit({
      goal: null,
      plan: p,
      iteration: 3,
      roundToolCalls: 0,
      idleRetries: 1,
    })
    expect(idle.kind).toBe('stop')
    // A silent stop with the plan still open is indistinguishable from a crash.
    expect(idle.kind === 'stop' && idle.notice).toContain('仍在进行')
  })

  it('stops at the iteration ceiling', () => {
    const step = decidePursuit({
      goal: null,
      plan: plan([todo('a', 1)]),
      iteration: MAX_PLAN_ITERATIONS,
      roundToolCalls: 3,
    })
    expect(step.kind).toBe('stop')
  })
})

describe('no pursuit state', () => {
  it('stops with neither a goal nor a plan', () => {
    expect(decidePursuit({ goal: null, plan: null, iteration: 0, roundToolCalls: 0 }).kind).toBe(
      'stop',
    )
  })
})
