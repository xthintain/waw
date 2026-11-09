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

export type PlanPursuitReason =
  'inactive' | 'all_done' | 'no_current' | 'max_iterations' | 'idle' | 'pursue'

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
  if (must.length === 0 || allMustDone(plan.todos)) return { pursue: false, reason: 'all_done' }
  if (!nextMustTodo(plan.todos)) return { pursue: false, reason: 'no_current' }
  if (iteration >= MAX_PLAN_ITERATIONS) return { pursue: false, reason: 'max_iterations' }
  // A model that produced no tool calls after the first round has stopped
  // moving; nudging it again would loop on text alone.
  if (iteration > 0 && roundToolCalls === 0) return { pursue: false, reason: 'idle' }

  return { pursue: true, reason: 'pursue' }
}
