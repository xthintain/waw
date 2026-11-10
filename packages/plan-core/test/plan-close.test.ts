/**
 * Ending a plan is an explicit step.
 *
 * Every must-complete item being closed used to flip the plan to `done` inside
 * `normalizePlan`. That made the model's own close invisible (it never happened)
 * and left no state in which "the work is finished, but the model has not closed
 * the plan" could be reminded. Now the plan stays `active` until a caller sets
 * the status, and pursuit reminds the model to do it — a bounded number of times.
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_CLOSE_REMINDERS,
  MAX_IDLE_RETRIES,
  buildPlanClosePrompt,
  buildPlanIdleRetryPrompt,
  decidePlanPursuit,
  normalizePlan,
  type Plan,
  type PlanTodo,
} from '../src/index.js'

const NOW = '2026-11-10T00:00:00.000Z'

function todo(id: string, order: number, status: PlanTodo['status']): PlanTodo {
  return {
    id,
    order,
    title: `todo ${id}`,
    mustComplete: true,
    status,
    scaffoldStep: 'manual',
    detailAnchor: `anchor-${id}`,
  }
}

function plan(todos: PlanTodo[], patch: Partial<Plan> = {}): Plan {
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: 'sample',
    objective: 'sample objective',
    status: 'active',
    todos,
    planDir: '.waw/plans/p1',
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  }
}

describe('a finished plan stays active until it is closed', () => {
  it('does not flip to done while normalizing', () => {
    const finished = plan([todo('t1', 1, 'completed'), todo('t2', 2, 'skipped')])
    expect(normalizePlan(finished).status).toBe('active')
  })

  it('keeps a plan with an open must todo active too', () => {
    const open = plan([todo('t1', 1, 'completed'), todo('t2', 2, 'in_progress')])
    expect(normalizePlan(open).status).toBe('active')
  })
})

describe('pursuit asks for the explicit close', () => {
  const finished = plan([todo('t1', 1, 'completed'), todo('t2', 2, 'completed')])

  it('needs_close even when the model answered the last reminder with prose', () => {
    // The idle guard must not swallow this state: "closed every item, then
    // stopped talking" is exactly what the reminder is for.
    expect(decidePlanPursuit({ plan: finished, iteration: 1, roundToolCalls: 0 })).toEqual({
      pursue: true,
      reason: 'needs_close',
      close: true,
    })
  })

  it('stops after MAX_CLOSE_REMINDERS instead of looping forever', () => {
    expect(
      decidePlanPursuit({
        plan: finished,
        iteration: MAX_CLOSE_REMINDERS,
        roundToolCalls: 0,
      }),
    ).toEqual({ pursue: false, reason: 'all_done' })
  })

  it('still pursues an open item instead of closing', () => {
    const open = plan([todo('t1', 1, 'completed'), todo('t2', 2, 'pending')])
    expect(decidePlanPursuit({ plan: open, iteration: 0, roundToolCalls: 0 })).toEqual({
      pursue: true,
      reason: 'pursue',
    })
  })

  it('never drives a plan with no must-complete items', () => {
    const none = plan([{ ...todo('t1', 1, 'pending'), mustComplete: false }])
    expect(decidePlanPursuit({ plan: none, iteration: 0, roundToolCalls: 0 })).toEqual({
      pursue: false,
      reason: 'all_done',
    })
  })
})

describe('a prose-only round gets one correction, then counts as idle', () => {
  const open = plan([todo('t1', 1, 'completed'), todo('t2', 2, 'pending')])

  it('retries once with an explicit "emit a tool call" prompt', () => {
    expect(decidePlanPursuit({ plan: open, iteration: 1, roundToolCalls: 0 })).toEqual({
      pursue: true,
      reason: 'idle_retry',
      retry: true,
    })
  })

  it('stops when the corrected round is prose again', () => {
    expect(
      decidePlanPursuit({
        plan: open,
        iteration: 2,
        roundToolCalls: 0,
        idleRetries: MAX_IDLE_RETRIES,
      }),
    ).toEqual({ pursue: false, reason: 'idle' })
  })

  it('does retry after work, only after a nudge', () => {
    expect(decidePlanPursuit({ plan: open, iteration: 0, roundToolCalls: 0 })).toEqual({
      pursue: true,
      reason: 'pursue',
    })
    expect(decidePlanPursuit({ plan: open, iteration: 1, roundToolCalls: 2 })).toEqual({
      pursue: true,
      reason: 'pursue',
    })
  })

  it('the retry prompt forbids announcing intent', () => {
    const prompt = buildPlanIdleRetryPrompt(open)
    expect(prompt).toContain('MUST emit a tool call')
    expect(prompt).toContain('Do not describe what you are about to do')
    expect(prompt).toContain('t2')
  })
})

describe('the close prompt names the tool', () => {
  it('tells the model to call cmd::plan::update and forbids prose-only completion', () => {
    const prompt = buildPlanClosePrompt(
      plan([todo('t1', 1, 'completed'), todo('t2', 2, 'completed')]),
    )
    expect(prompt).toContain('cmd::plan::update')
    expect(prompt).toContain('status "done"')
    expect(prompt).toContain('2/2')
    expect(prompt).toContain('Do not announce completion in prose')
  })
})
