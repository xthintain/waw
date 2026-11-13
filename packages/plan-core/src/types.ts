/**
 * Plan 的共享类型。
 *
 * Core 不重新声明契约：`SessionPlan` / `PlanTodoItem` 由 `@waw/shared-types`
 * 定义，这是 web、TUI、desktop 三方唯一认可的 wire/磁盘形状。这里只补上
 * TUI 与后端都需要的 `weight`（可选，旧计划缺省即 `standard`），并给类型起
 * 短名，让规则代码读起来像领域代码而不是契约代码。
 */
import type {
  PlanStage,
  PlanTodoItem,
  PlanTodoKind,
  PlanTodoStatus,
  SessionPlan,
  SessionPlanKind,
  SessionPlanStatus,
  PlanWeight,
} from '@waw/shared-types'

export type Plan = SessionPlan
export type PlanTodo = PlanTodoItem
export type PlanKind = SessionPlanKind
export type PlanStatus = SessionPlanStatus

export type { PlanStage, PlanTodoKind, PlanTodoStatus, PlanWeight }

/** 计划目标的最大长度；web 与 TUI 共用这一条。 */
export const PLAN_OBJECTIVE_MAX = 4000
