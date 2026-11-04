/**
 * Which of the three working stages a plan TODO belongs to.
 *
 * The stage is what makes "read the right book at the right moment" possible:
 * the summary the model receives for its current todo names both the stage and
 * the one skill book to read for it, so the method lives in five small books
 * instead of a wall of static prompt text.
 *
 * `stage` on a todo is OPTIONAL on purpose. Plans written before this field
 * existed (and plans written by the web runtime, which shares the file layout
 * but not this schema) must keep working, so `stageOfTodo` falls back to the
 * scaffold step and, failing that, to the first stage — the conservative answer,
 * since locate is the one stage that is never wrong to start with.
 */
import type { PlanStage, PlanTodo } from '../plan-goal/store.js'

/** The books that teach each stage, in `tui/skills/`. */
export const STAGE_SKILL_IDS: Record<PlanStage, string> = {
  locate: 'waw-stage-locate',
  implement: 'waw-stage-implement',
  verify: 'waw-stage-verify',
}

/**
 * Scaffold step → stage. Covers `TEMPLATES` in `tools.ts` row for row; a step
 * not listed here (a template edit that forgot this table, or a todo renamed by
 * the model) reads as locate.
 */
export const STAGE_BY_SCAFFOLD: Record<string, PlanStage> = {
  // project
  'gather-requirements': 'locate',
  'freeze-decisions': 'locate',
  'write-principles': 'implement',
  'scaffold-dirs': 'implement',
  'logging-baseline': 'implement',
  verify: 'verify',
  // feature
  'clarify-scope': 'locate',
  'blast-radius': 'locate',
  'write-plan': 'locate',
  implement: 'implement',
  'test-verify': 'verify',
  'docs-sync': 'verify',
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

/** The skill book id to read when entering this stage. */
export function stageSkillId(todo: Pick<PlanTodo, 'stage' | 'scaffoldStep'>): string {
  return STAGE_SKILL_IDS[stageOfTodo(todo)]
}
