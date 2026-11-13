/**
 * 计划 TODO 属于哪个工作阶段。
 *
 * 阶段让「在正确的时刻读正确的那本书」成为可能：模型收到的 currentTodo 摘要
 * 同时给出 stage 与对应技能书 id，方法因此落在几本小书里，而不是一大段静态提示。
 *
 * 阶段推导本身在 `@waw/plan-core`（与 TUI 同一张表）；这里只保留 agent-service
 * 随包发布的那几本书的 id。
 */
import type { PlanStage, PlanTodoItem } from '@desktop/shared-types'
import { stageOfTodo } from '@waw/plan-core'

export { STAGE_BY_SCAFFOLD, isPlanStage, stageOfTodo } from '@waw/plan-core'

/** 各阶段对应的随包技能书 id（`services/agent-service/skills/<id>/SKILL.md`）。 */
export const STAGE_SKILL_IDS: Record<PlanStage, string> = {
  locate: 'waw-stage-locate',
  implement: 'waw-stage-implement',
  verify: 'waw-stage-verify',
}

/** 进入该阶段时该读的那本书。 */
export function stageSkillId(todo: Pick<PlanTodoItem, 'stage' | 'scaffoldStep'>): string {
  return STAGE_SKILL_IDS[stageOfTodo(todo)]
}
