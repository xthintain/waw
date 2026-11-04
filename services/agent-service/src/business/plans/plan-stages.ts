/**
 * 计划 TODO 属于哪个工作阶段。
 *
 * 阶段让「在正确的时刻读正确的那本书」成为可能：模型收到的 currentTodo 摘要
 * 同时给出 stage 与对应技能书 id，方法因此落在几本小书里，而不是一大段静态提示。
 *
 * todo.stage 故意是**可选**的：本字段加入前写下的计划、以及与 web 共用同一份
 * todos.json 的旧客户端都没有它。stageOfTodo 先看显式 stage，再按 scaffoldStep
 * 回退，最后落到 locate —— 这是最保守的答案，因为从 locate 开始永远不会错。
 */
import type { PlanStage, PlanTodoItem } from '@waw/shared-types'

/** 各阶段对应的随包技能书 id（`services/agent-service/skills/<id>/SKILL.md`）。 */
export const STAGE_SKILL_IDS: Record<PlanStage, string> = {
  locate: 'waw-stage-locate',
  implement: 'waw-stage-implement',
  verify: 'waw-stage-verify',
}

/**
 * scaffold 步骤 → 阶段。与 session-plan.service 的 TEMPLATES 逐行对应；
 * 未列出的步骤（模板改了却忘了这张表，或模型改过标题）按 locate 处理。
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

/** 一条 todo 的阶段：显式 stage 优先，否则由 scaffoldStep 推导。 */
export function stageOfTodo(todo: Pick<PlanTodoItem, 'stage' | 'scaffoldStep'>): PlanStage {
  if (isPlanStage(todo.stage)) return todo.stage
  return STAGE_BY_SCAFFOLD[todo.scaffoldStep] ?? 'locate'
}

/** 进入该阶段时该读的那本书。 */
export function stageSkillId(todo: Pick<PlanTodoItem, 'stage' | 'scaffoldStep'>): string {
  return STAGE_SKILL_IDS[stageOfTodo(todo)]
}
