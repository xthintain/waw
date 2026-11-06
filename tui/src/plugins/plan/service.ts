/**
 * Plan 的读写门面：纯变更（mutations.ts） + `.waw/plans` 落盘 + 变更广播。
 *
 * 模型工具和桌面宿主路由都通过它改计划，因此「保存后谁会收到 plan_updated」
 * 只有一个答案。读写的文件布局没有变化（每个会话一份 JSON），嵌套只是 JSON
 * 里的可选字段。
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  PLAN_OBJECTIVE_MAX,
  readPlan,
  sessionKey,
  writePlan,
  type Plan,
  type PlanKind,
  type PlanStage,
  type PlanStatus,
  type PlanTodo,
  type PlanWeight,
} from '../plan-goal/store.js'
import {
  addTodo,
  deleteTodo,
  setPlanStatus,
  slugify,
  updateTodo,
  type AddTodoInput,
  type PlanMutation,
  type UpdateTodoInput,
} from './mutations.js'

/** 计划变了：`plan === null` 表示被清除。 */
export type PlanChange = (plan: Plan | null, sessionId?: string) => void

export interface CreatePlanInput {
  objective: string
  kind?: PlanKind
  /** Default `standard`; `quick` is the 3-step plan, `deep` adds impact/release. */
  weight?: PlanWeight
  title?: string
}

export type PlanServiceResult =
  { ok: true; plan: Plan | null; deleted?: number } | { ok: false; error: string }

export interface PlanService {
  read(sessionId?: string): Promise<Plan | null>
  create(input: CreatePlanInput, sessionId?: string): Promise<PlanServiceResult>
  addTodo(input: AddTodoInput, sessionId?: string): Promise<PlanServiceResult>
  updateTodo(input: UpdateTodoInput, sessionId?: string): Promise<PlanServiceResult>
  deleteTodo(todoId: string, sessionId?: string): Promise<PlanServiceResult>
  setStatus(status: PlanStatus, sessionId?: string): Promise<PlanServiceResult>
  clear(sessionId?: string): Promise<PlanServiceResult>
}

/**
 * The starting plan for each kind, ordered locate → implement → verify.
 *
 * The stage is carried on the row, not inferred at read time, because a row's
 * title may be rewritten (`update_todo` takes a title) while the step it stands
 * for stays the same. `STAGE_BY_SCAFFOLD` in `stages.ts` is the fallback for
 * todos that have no stage at all.
 */
export const PLAN_TEMPLATES: Record<
  PlanKind,
  Array<{ scaffoldStep: string; title: string; stage: PlanStage }>
> = {
  project: [
    { scaffoldStep: 'gather-requirements', title: '采集主题与必须询问项', stage: 'locate' },
    { scaffoldStep: 'freeze-decisions', title: '固化技术决策（门槛 Q71–Q74）', stage: 'locate' },
    {
      scaffoldStep: 'write-principles',
      title: '写 docs/project-principles.md',
      stage: 'implement',
    },
    { scaffoldStep: 'scaffold-dirs', title: '初始化目录与工程配置', stage: 'implement' },
    { scaffoldStep: 'logging-baseline', title: '日志 / request id 骨架就位', stage: 'implement' },
    { scaffoldStep: 'verify', title: '跑通最小闭环并记录验证', stage: 'verify' },
  ],
  // spec-kit driven: each step names an artifact to write and the book that
  // explains the step. `stages.ts` maps the scaffold step to that book, so the
  // model reads one method at a time instead of a wall of planning rules.
  feature: [
    { scaffoldStep: 'specify', title: '写规格：用户故事、FR/SC、验收场景', stage: 'locate' },
    { scaffoldStep: 'clarify', title: '消歧：≤3 个问题一次问全并记录', stage: 'locate' },
    { scaffoldStep: 'spec-plan', title: '技术计划：上下文、原则检查、影响面', stage: 'locate' },
    { scaffoldStep: 'spec-tasks', title: '任务拆分：T###、[P]、按用户故事', stage: 'locate' },
    { scaffoldStep: 'spec-analyze', title: '一致性分析：覆盖、重复、歧义', stage: 'locate' },
    { scaffoldStep: 'spec-implement', title: '按 tasks.md 逐项实现并勾选', stage: 'implement' },
    { scaffoldStep: 'spec-verify', title: '验收对照 SC + 勾 checklist', stage: 'verify' },
  ],
  problem: [
    { scaffoldStep: 'reproduce', title: '稳定复现与现象记录', stage: 'locate' },
    { scaffoldStep: 'hypothesize', title: '假设与排除顺序', stage: 'locate' },
    { scaffoldStep: 'evidence', title: '收集证据（日志/代码路径）', stage: 'locate' },
    { scaffoldStep: 'fix', title: '最小修复', stage: 'implement' },
    { scaffoldStep: 'regression', title: '回归验证', stage: 'verify' },
    { scaffoldStep: 'postmortem', title: '简要复盘', stage: 'verify' },
  ],
}

export function inferPlanKind(objective: string): PlanKind {
  const o = objective.toLowerCase()
  if (/bug|fix|报错|故障|排障|reproduce|error/.test(o)) return 'problem'
  if (/新项目|从零|scaffold|初始化项目|create project|新建/.test(o)) return 'project'
  return 'feature'
}

type TemplateRow = { scaffoldStep: string; title: string; stage: PlanStage }

/**
 * The whole plan for a small, reversible change: decide what "done" means, make
 * the change, prove it. No spec-kit, no artifact documents, no template rows
 * that do not apply.
 */
export const QUICK_TEMPLATE: TemplateRow[] = [
  { scaffoldStep: 'frame', title: '定形：范围、落点与验收证据', stage: 'locate' },
  { scaffoldStep: 'change', title: '实施最小改动，改完立刻验证', stage: 'implement' },
  { scaffoldStep: 'verify', title: '用真实入口复核并留下证据', stage: 'verify' },
]

/**
 * Rows a deep plan adds to the kind template.
 *
 * `blast-radius` goes after the last locate row (impact is decided before any
 * code); observability goes after the last implement row; rollback goes just
 * before the last verify row. Each stays inside its stage, so the plan still
 * moves strictly locate → implement → verify.
 */
export const DEEP_ROWS = {
  blastRadius: {
    scaffoldStep: 'blast-radius',
    title: '影响面：调用方、协议、数据与发布路径',
    stage: 'locate',
  },
  observability: {
    scaffoldStep: 'observability',
    title: '观测：上线后看哪些日志/指标，怎样算成功',
    stage: 'implement',
  },
  rollback: {
    scaffoldStep: 'rollback',
    title: '回滚/降级：触发条件、步骤与验证',
    stage: 'verify',
  },
} satisfies Record<string, TemplateRow>

function templateFor(kind: PlanKind, weight: PlanWeight): TemplateRow[] {
  if (weight === 'quick') return QUICK_TEMPLATE.map((row) => ({ ...row }))
  const rows = PLAN_TEMPLATES[kind].map((row) => ({ ...row }))
  if (weight !== 'deep') return rows
  const lastLocate = rows.map((row) => row.stage).lastIndexOf('locate')
  rows.splice(lastLocate + 1, 0, { ...DEEP_ROWS.blastRadius })
  // Observability is implementation work: decide what proves it works in the
  // real environment before verification starts. Rollback is the last thing
  // before final acceptance. Keeping each insert inside its stage means the
  // plan still moves strictly locate → implement → verify.
  const lastImplement = rows.map((row) => row.stage).lastIndexOf('implement')
  rows.splice(lastImplement + 1, 0, { ...DEEP_ROWS.observability })
  const lastVerify = rows.map((row) => row.stage).lastIndexOf('verify')
  rows.splice(lastVerify, 0, { ...DEEP_ROWS.rollback })
  return rows
}

function buildTodos(kind: PlanKind, weight: PlanWeight): PlanTodo[] {
  return templateFor(kind, weight).map((row, index) => {
    const order = index + 1
    return {
      id: `t${order}`,
      order,
      title: row.title,
      mustComplete: true,
      status: index === 0 ? 'in_progress' : 'pending',
      scaffoldStep: row.scaffoldStep,
      detailAnchor: slugify(`${order}-${row.title}`),
      stage: row.stage,
    }
  })
}

export function createPlanService(workspaceRoot: string, onChange?: PlanChange): PlanService {
  const read = (sessionId?: string): Promise<Plan | null> => readPlan(workspaceRoot, sessionId)

  const commit = async (plan: Plan, sessionId?: string): Promise<PlanServiceResult> => {
    await writePlan(workspaceRoot, plan)
    onChange?.(plan, sessionId)
    return { ok: true, plan }
  }

  const mutate = async (
    operation: (plan: Plan) => PlanMutation,
    sessionId?: string,
  ): Promise<PlanServiceResult> => {
    const plan = await read(sessionId)
    if (!plan || plan.status === 'cleared') return { ok: false, error: 'no active plan' }
    const result = operation(plan)
    if (!result.ok) return result
    await commit(result.plan, sessionId)
    return result.deleted === undefined
      ? { ok: true, plan: result.plan }
      : { ok: true, plan: result.plan, deleted: result.deleted }
  }

  return {
    read,
    async create(input, sessionId) {
      const objective = input.objective.trim()
      if (!objective) return { ok: false, error: 'plan objective must not be empty' }
      if (objective.length > PLAN_OBJECTIVE_MAX) {
        return {
          ok: false,
          error: `plan objective must be at most ${PLAN_OBJECTIVE_MAX} characters`,
        }
      }
      const kind = input.kind ?? inferPlanKind(objective)
      const weight = input.weight ?? 'standard'
      const title = input.title?.trim() || objective.slice(0, 80)
      const id = randomUUID().replace(/-/g, '').slice(0, 16)
      const now = new Date().toISOString()
      const plan: Plan = {
        id,
        sessionId: sessionKey(sessionId),
        kind,
        weight,
        title,
        objective,
        status: 'active',
        todos: buildTodos(kind, weight),
        planDir: join('.waw', 'plans', id),
        createdAt: now,
        updatedAt: now,
      }
      return commit(plan, sessionId)
    },
    addTodo: (input, sessionId) => mutate((plan) => addTodo(plan, input), sessionId),
    updateTodo: (input, sessionId) => mutate((plan) => updateTodo(plan, input), sessionId),
    deleteTodo: (todoId, sessionId) => mutate((plan) => deleteTodo(plan, todoId), sessionId),
    setStatus: (status, sessionId) => mutate((plan) => setPlanStatus(plan, status), sessionId),
    async clear(sessionId) {
      const plan = await read(sessionId)
      if (!plan) return { ok: true, plan: null }
      const cleared = { ...plan, status: 'cleared' as PlanStatus }
      await writePlan(workspaceRoot, cleared)
      onChange?.(null, sessionId)
      return { ok: true, plan: null }
    },
  }
}
