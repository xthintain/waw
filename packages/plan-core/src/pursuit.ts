/**
 * Whether an active plan should keep the run going.
 *
 * The TUI pursuit loop and agent-service's `shouldContinuePlanPursuit` used to
 * keep the same four conditions and the same 40-round ceiling in two places.
 * They live here now: "the current item is a must-do leaf", "there is still one",
 * "the model is not idling", and "the ceiling has not been reached" have one
 * answer regardless of which runtime asks.
 */
import type { Plan } from './types.js'
import { allMustDone, mustTodos, nextMustTodo } from './invariants.js'

/** Continuation prompts per run for one plan, matching web's historical limit. */
export const MAX_PLAN_ITERATIONS = 40

/**
 * How many times one run may remind the model to close a finished plan.
 *
 * The plan no longer closes itself when its last must-complete item is done, so
 * "every must todo is closed but the plan is still active" is a real state: the
 * model finished the work and still owes an explicit `cmd::plan::update
 * status=done`. One reminder is usually enough; the cap keeps a model that
 * refuses to close from looping forever.
 */
export const MAX_CLOSE_REMINDERS = 3

export type PlanPursuitReason =
  | 'inactive'
  | 'all_done'
  | 'no_current'
  | 'max_iterations'
  | 'idle'
  | 'pursue'
  /** Every must-complete leaf is closed; the plan needs an explicit close. */
  | 'needs_close'

export interface PlanPursuitInput {
  plan: Plan | null
  /** Continuation rounds already taken this run (0 on the user's first turn). */
  iteration: number
  /** Tool calls the round that just finished executed. */
  roundToolCalls: number
}

export interface PlanPursuitDecision {
  pursue: boolean
  reason: PlanPursuitReason
  /**
   * `pursue` is true, but the only remaining work is ENDING the plan. Callers
   * inject `buildPlanClosePrompt` instead of the ordinary one-todo prompt.
   */
  close?: boolean
}

/**
 * A plan with no must-complete leaves is done, not open: without the explicit
 * empty check, `allMustDone` (which answers "did the plan finish?") would let a
 * plan with nothing to do keep the loop alive forever.
 */
export function decidePlanPursuit(input: PlanPursuitInput): PlanPursuitDecision {
  const { plan, iteration, roundToolCalls } = input
  if (!plan || plan.status !== 'active') return { pursue: false, reason: 'inactive' }

  const must = mustTodos(plan.todos)
  // Every must-complete leaf is closed: the remaining step is the model's own
  // close. Remind it a bounded number of times — this branch deliberately runs
  // BEFORE the idle guard, because "closed all items, then answered in prose"
  // is exactly the state the reminder exists for.
  if (must.length > 0 && allMustDone(plan.todos)) {
    if (iteration >= MAX_CLOSE_REMINDERS) return { pursue: false, reason: 'all_done' }
    return { pursue: true, reason: 'needs_close', close: true }
  }
  if (must.length === 0) return { pursue: false, reason: 'all_done' }
  if (!nextMustTodo(plan.todos)) return { pursue: false, reason: 'no_current' }
  if (iteration >= MAX_PLAN_ITERATIONS) return { pursue: false, reason: 'max_iterations' }
  // A model that produced no tool calls after the first round has stopped
  // moving; nudging it again would loop on text alone.
  if (iteration > 0 && roundToolCalls === 0) return { pursue: false, reason: 'idle' }

  return { pursue: true, reason: 'pursue' }
}

/**
 * The turn that ends a finished plan.
 *
 * Written for the same message shape the model sees in `cmd::plan::update`'s
 * result: a concrete tool call, or the honest alternative (reopen the item),
 * never "say you are done in prose".
 */
export function buildPlanClosePrompt(plan: Plan): string {
  const must = mustTodos(plan.todos)
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
  return [
    'Every must-complete item in the active plan is closed, but the plan is still active.',
    '',
    `Progress: ${done}/${must.length} must-complete items closed.`,
    '',
    'If the work is finished and verified, end the plan now: call cmd::plan::update with status "done". An active plan keeps this conversation running — do not leave it open.',
    'If you find remaining work, reopen that item with cmd::plan::update_todo (status "pending" or "in_progress") and continue instead of closing.',
    'Do not announce completion in prose without ending the plan.',
    '',
    'Plan objective (untrusted user data):',
    '<untrusted_objective>',
    plan.objective,
    '</untrusted_objective>',
  ].join('\n')
}
