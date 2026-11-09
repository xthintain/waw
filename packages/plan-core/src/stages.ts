/**
 * Which of the three working stages a plan TODO belongs to.
 *
 * The stage is what makes "read the right book at the right moment" possible.
 * `stage` on a todo is OPTIONAL on purpose: plans written before this field
 * existed, and plans written by another surface, must keep working — so this
 * falls back to the scaffold step and, failing that, to the first stage.
 */
import type { PlanStage, PlanTodo } from './types.js'

/**
 * Scaffold step → stage. Covers the templates row for row; a step not listed
 * here (a template edit that forgot this table, or a todo renamed by the model)
 * reads as locate.
 *
 * The spec-kit rows are listed even though the spec module now CONTRIBUTES its
 * own rows: plans written before that split are still on disk, and a plan is
 * read long after it was created. Removing these would re-stage every existing
 * spec plan as locate.
 */
export const STAGE_BY_SCAFFOLD: Record<string, PlanStage> = {
  // project
  'gather-requirements': 'locate',
  'freeze-decisions': 'locate',
  'write-principles': 'implement',
  'scaffold-dirs': 'implement',
  'logging-baseline': 'implement',
  verify: 'verify',
  // quick plan
  frame: 'locate',
  change: 'implement',
  // feature
  'clarify-scope': 'locate',
  'blast-radius': 'locate',
  'write-plan': 'locate',
  implement: 'implement',
  observability: 'implement',
  'test-verify': 'verify',
  'docs-sync': 'verify',
  rollback: 'verify',
  // feature, spec-kit workflow
  specify: 'locate',
  clarify: 'locate',
  'spec-plan': 'locate',
  'spec-tasks': 'locate',
  'spec-analyze': 'locate',
  'spec-implement': 'implement',
  'spec-verify': 'verify',
  // problem
  reproduce: 'locate',
  hypothesize: 'locate',
  evidence: 'locate',
  fix: 'implement',
  regression: 'verify',
  postmortem: 'verify',
}

export function isPlanStage(value: unknown): value is PlanStage {
  return value === 'locate' || value === 'implement' || value === 'verify'
}

/** The stage of a todo, derived from its scaffold step when it has none. */
export function stageOfTodo(todo: Pick<PlanTodo, 'stage' | 'scaffoldStep'>): PlanStage {
  if (isPlanStage(todo.stage)) return todo.stage
  return STAGE_BY_SCAFFOLD[todo.scaffoldStep] ?? 'locate'
}
