/**
 * The feature plan the spec module contributes to Plan mode.
 *
 * Plan mode owns the plan; it does not own the spec workflow. These rows name
 * `spec::*` capabilities and `waw-spec-*` books, so they may only appear in a
 * plan while this module is on — a runtime without it gets plan-core's plain
 * six-step feature template instead of a plan whose every row is a dead end.
 *
 * The row shape is plan-core's `TemplateRow`, not a spec type: this is a
 * contribution to someone else's structure, and the contributor adapts.
 */
import type { TemplateRow } from '@waw/plan-core'

export const SPEC_PLAN_STEPS: readonly TemplateRow[] = [
  { scaffoldStep: 'specify', title: '写规格：用户故事、FR/SC、验收场景', stage: 'locate' },
  { scaffoldStep: 'clarify', title: '消歧：≤3 个问题一次问全并记录', stage: 'locate' },
  { scaffoldStep: 'spec-plan', title: '技术计划：上下文、原则检查、影响面', stage: 'locate' },
  { scaffoldStep: 'spec-tasks', title: '任务拆分：T###、[P]、按用户故事', stage: 'locate' },
  { scaffoldStep: 'spec-analyze', title: '一致性分析：覆盖、重复、歧义', stage: 'locate' },
  { scaffoldStep: 'spec-implement', title: '按 tasks.md 逐项实现并勾选', stage: 'implement' },
  { scaffoldStep: 'spec-verify', title: '验收对照 SC + 勾 checklist', stage: 'verify' },
]
