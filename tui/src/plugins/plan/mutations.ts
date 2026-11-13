/**
 * Plan TODO 的纯变更逻辑——现在由 `@waw/plan-core` 拥有。
 *
 * 同一套不变量有三个入口：模型工具（`cmd::plan::*`）、桌面 UI 的宿主路由
 * （`/plan/todo`）以及创建模板时的初始化。规则若各写一遍，「谁是 current」
 * 就会出现多个答案。这里只做转发，保留原有 import 路径，让调用点无需迁移。
 */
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
} from '@waw/plan-core'
export type { AddTodoInput, PlanMutation, UpdateTodoInput } from '@waw/plan-core'
