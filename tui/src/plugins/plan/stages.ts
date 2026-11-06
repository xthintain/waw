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
 * The two books for BUILDING a plan, not for executing one.
 *
 * `frame` is also the first todo of a quick plan, so it is looked up like a
 * stage book; `decompose` is a construction-time read named in the create
 * result, not a todo — there is no step called "decompose" to execute.
 */
export const PLAN_CONSTRUCTION_SKILL_IDS = {
  frame: 'waw-plan-frame',
  decompose: 'waw-plan-decompose',
} as const

export const PLAN_SKILL_BY_SCAFFOLD: Record<string, string> = {
  frame: PLAN_CONSTRUCTION_SKILL_IDS.frame,
}

/**
 * The spec-kit books, one per planning step.
 *
 * A feature plan runs the spec workflow, and each step has its own method. Naming
 * the book per scaffold step is what keeps that method out of the prompt: the
 * model reads exactly the step it is on, then the next one.
 */
export const SPEC_SKILL_BY_SCAFFOLD: Record<string, string> = {
  specify: 'waw-spec-specify',
  clarify: 'waw-spec-clarify',
  'spec-plan': 'waw-spec-plan',
  'spec-tasks': 'waw-spec-tasks',
  'spec-analyze': 'waw-spec-analyze',
  'spec-implement': 'waw-spec-implement',
  'spec-verify': 'waw-spec-verify',
}

/**
 * The capability tool that carries each spec book.
 *
 * Since `spec::*` injects its own method book at call time, a feature todo does
 * not need a separate `skill::read`; naming the tool is enough to tell the model
 * where to start. Stage books (locate/implement/verify) are a different case and
 * still come from `skill::read`.
 */
export const SPEC_TOOL_BY_SCAFFOLD: Record<string, string> = {
  specify: 'spec::specify',
  clarify: 'spec::clarify',
  'spec-plan': 'spec::plan',
  'spec-tasks': 'spec::tasks',
  'spec-analyze': 'spec::analyze',
  'spec-implement': 'spec::implement',
  'spec-verify': 'spec::verify',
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

/** The skill book id to read when entering this stage. */
export function stageSkillId(todo: Pick<PlanTodo, 'stage' | 'scaffoldStep'>): string {
  const constructionBook = PLAN_SKILL_BY_SCAFFOLD[todo.scaffoldStep]
  if (constructionBook) return constructionBook
  const specBook = SPEC_SKILL_BY_SCAFFOLD[todo.scaffoldStep]
  if (specBook) return specBook
  return STAGE_SKILL_IDS[stageOfTodo(todo)]
}
