/**
 * Which of the three working stages a plan TODO belongs to.
 *
 * The stage is what makes "read the right book at the right moment" possible.
 * `stage` on a todo is OPTIONAL on purpose: plans written before this field
 * existed, and plans written by another surface, must keep working — so this
 * falls back to the scaffold step and, failing that, to the first stage.
 *
 * The fallback table lives in `@waw/shared-types`, not here: the desktop panel
 * cannot import this package (it is outside the pnpm workspace and `invariants`
 * pulls in `node:crypto`), but it must group spec rows exactly like the TUI.
 * This file keeps the rule functions; the data is contract.
 */
import { STAGE_BY_SCAFFOLD } from '@waw/shared-types'
import type { PlanStage, PlanTodo } from './types.js'

export { PLAN_STAGE_ORDER, STAGE_BY_SCAFFOLD } from '@waw/shared-types'

export function isPlanStage(value: unknown): value is PlanStage {
  return value === 'locate' || value === 'implement' || value === 'verify'
}

/** The stage of a todo, derived from its scaffold step when it has none. */
export function stageOfTodo(todo: Pick<PlanTodo, 'stage' | 'scaffoldStep'>): PlanStage {
  if (isPlanStage(todo.stage)) return todo.stage
  return STAGE_BY_SCAFFOLD[todo.scaffoldStep] ?? 'locate'
}
