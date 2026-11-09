/**
 * The prompt's task-chain router, rendered from `@waw/plan-core`'s route table.
 *
 * The prose used to be the map: eleven hand-written lines, each naming its own
 * kind/weight and book, which drifted from `playbookForPlan` whenever one side
 * changed. Now the table is the map and this file only formats it — editing the
 * router means editing a `TaskRoute` row.
 *
 * The table is static prompt text for the same reason `STAGE_METHOD_RULES` is:
 * a composition that rebuilds the prompt must not lose the thing that decides
 * what the plan is.
 */
import { TASK_ROUTES, type TaskRoute } from '@waw/plan-core'

function shape(route: TaskRoute): string {
  const planShape = `${route.kind ? `${route.kind}/` : ''}${route.weight}`
  return route.note ? `${planShape}（${route.note}）` : planShape
}

export function renderTaskChainRouter(): string[] {
  return [
    '## 任务链路选择（先判定，再建计划）',
    '先判断用户这句话属于哪条链路，再决定 cmd::plan::create 的 kind/weight 与第一步；链路细节读右侧那本 playbook，不要把全部步骤写进推理。',
    ...TASK_ROUTES.map(
      (route) => `- ${route.intent} → ${shape(route)} → ${route.opening} → ${route.playbook}`,
    ),
    '不确定时选 feature/standard，并在第一个 locate todo 里写清「走哪条链路、完成证据是什么」。链路只在这里选一次；计划开始后按 currentTodo.skill 读当前阶段书。',
  ]
}
