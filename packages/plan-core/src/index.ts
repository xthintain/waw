/**
 * Plan 的纯规则层。
 *
 * 这里没有磁盘、没有 UI、没有 spec/goal/宿主：只有类型、不变量、起始模板与
 * 路由。web 与 TUI 各自实现存储适配器，但读出的对象都经过同一套
 * `normalizePlan`，同一个问题只有一个答案。
 */
export type {
  Plan,
  PlanKind,
  PlanStage,
  PlanStatus,
  PlanTodo,
  PlanTodoKind,
  PlanTodoStatus,
  PlanWeight,
} from './types.js'
export { PLAN_OBJECTIVE_MAX } from './types.js'
export { PLAN_WEIGHTS } from '@waw/shared-types'

export {
  MAX_PLAN_DEPTH,
  addTodo,
  allMustDone,
  childrenOf,
  currentTodo,
  deleteTodo,
  hasChildren,
  isLeaf,
  mustTodos,
  nextMustTodo,
  normalizePlan,
  setPlanStatus,
  slugify,
  todoDepth,
  todoKind,
  updateTodo,
} from './invariants.js'
export type { AddTodoInput, PlanMutation, UpdateTodoInput } from './invariants.js'

export {
  DEEP_ROWS,
  PLAIN_FEATURE_TEMPLATE,
  PLAN_TEMPLATES,
  QUICK_TEMPLATE,
  buildTemplateTodos,
  inferPlanKind,
  templateFor,
} from './templates.js'
export type { TemplateRow } from './templates.js'

export { PLAYBOOK_IDS, TASK_ROUTES, planRoute, routeShape } from './route.js'
export type { PlaybookId, TaskRoute } from './route.js'

export { PLAN_STAGE_ORDER, STAGE_BY_SCAFFOLD, isPlanStage, stageOfTodo } from './stages.js'

export {
  MAX_CLOSE_REMINDERS,
  MAX_IDLE_RETRIES,
  MAX_PLAN_ITERATIONS,
  buildPlanClosePrompt,
  buildPlanIdleRetryPrompt,
  decidePlanPursuit,
} from './pursuit.js'
export type { PlanPursuitDecision, PlanPursuitInput, PlanPursuitReason } from './pursuit.js'
