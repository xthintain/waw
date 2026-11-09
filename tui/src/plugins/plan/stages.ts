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
import { stageOfTodo } from '@waw/plan-core'
import type { PlanStage, PlanTodo } from './store.js'

export { STAGE_BY_SCAFFOLD, isPlanStage, stageOfTodo } from '@waw/plan-core'

/** The books that teach each stage, in `tui/skills/`. */
export const STAGE_SKILL_IDS: Record<PlanStage, string> = {
  locate: 'waw-stage-locate',
  implement: 'waw-stage-implement',
  verify: 'waw-stage-verify',
}

/**
 * The book for BUILDING a plan, not for executing one.
 *
 * It used to be two (`frame` + `decompose`); they now live in one book because
 * both answered the same question — what the plan should look like before work
 * starts — and the model had to read two methods to create one plan. `frame` is
 * also the first todo of a quick plan, so it is looked up like a stage book.
 */
export const PLAN_CONSTRUCTION_SKILL_IDS = {
  frame: 'waw-plan-frame',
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

/** The skill book id to read when entering this stage. */
export function stageSkillId(todo: Pick<PlanTodo, 'stage' | 'scaffoldStep'>): string {
  const constructionBook = PLAN_SKILL_BY_SCAFFOLD[todo.scaffoldStep]
  if (constructionBook) return constructionBook
  const specBook = SPEC_SKILL_BY_SCAFFOLD[todo.scaffoldStep]
  if (specBook) return specBook
  return STAGE_SKILL_IDS[stageOfTodo(todo)]
}
