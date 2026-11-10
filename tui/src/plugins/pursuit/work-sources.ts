/**
 * What can keep a session running, in priority order.
 *
 * Pursuit used to hard-code "goal first, else plan" inside one function. The
 * two rules have different lifecycles (a goal runs until it is completed or
 * paused; a plan advances one TODO at a time with a round ceiling), so they are
 * now separate sources that say whether they have work. The registry fixes the
 * order the same way web does — goal before plan — and adding a third source is
 * an entry here rather than another branch in the decision.
 *
 * Pure: no disk, no events. The caller reads the files and persists the result.
 */
import { decidePlanPursuit } from '@waw/plan-core'
import type { Goal, GoalPursuitPhase } from '../goal/store.js'
import type { Plan } from '../plan/store.js'

export interface WorkSourceContext {
  goal: Goal | null
  plan: Plan | null
  /** Continuation rounds already taken this run (0 on the user's first turn). */
  iteration: number
  /** Tool calls the round that just finished executed. */
  roundToolCalls: number
  /** Prose-only corrections already spent this run (see MAX_IDLE_RETRIES). */
  idleRetries?: number
}

export type WorkSourceResult =
  | { kind: 'goal'; goal: Goal }
  /** `close` means every must todo is done and the plan owes its explicit end. */
  | { kind: 'plan'; plan: Plan; close?: boolean; retry?: boolean }
  | null

export interface WorkSource {
  id: 'goal' | 'plan'
  /** The work this source has right now, or `null`. */
  next(ctx: WorkSourceContext): WorkSourceResult
}

/**
 * Goals alternate audit → continue, and count only completed continuation
 * cycles. Both advance here so the persisted counter is what the next run reads
 * after a resume.
 */
const goalSource: WorkSource = {
  id: 'goal',
  next({ goal }) {
    if (goal?.status !== 'active') return null
    const nextPhase: GoalPursuitPhase = goal.pursuitPhase === 'audit' ? 'continue' : 'audit'
    return {
      kind: 'goal',
      goal: {
        ...goal,
        iterationCount: (goal.iterationCount ?? 0) + 1,
        pursuitPhase: nextPhase,
      },
    }
  },
}

/** The plan's leaf/idle/ceiling rules live in `@waw/plan-core`. */
const planSource: WorkSource = {
  id: 'plan',
  next({ plan, iteration, roundToolCalls, idleRetries }) {
    if (!plan) return null
    const decision = decidePlanPursuit({ plan, iteration, roundToolCalls, idleRetries })
    if (!decision.pursue) return null
    return {
      kind: 'plan',
      plan,
      ...(decision.close ? { close: true } : {}),
      ...(decision.retry ? { retry: true } : {}),
    }
  },
}

/** Goal pending takes precedence over plan pending, matching web's pursuit. */
export const PURSUIT_WORK_SOURCES: readonly WorkSource[] = [goalSource, planSource]
