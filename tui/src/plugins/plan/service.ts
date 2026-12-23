/**
 * Plan 的读写门面：纯变更（mutations.ts） + `.waw/plans` 落盘 + 变更广播。
 *
 * 模型工具和桌面宿主路由都通过它改计划，因此「保存后谁会收到 plan_updated」
 * 只有一个答案。读写的文件布局没有变化（每个会话一份 JSON），嵌套只是 JSON
 * 里的可选字段。
 */
import { randomUUID } from 'node:crypto'
import { buildTemplateTodos, inferPlanKind, type TemplateRow } from '@waw/plan-core'

/**
 * Templates and the kind inference now live in `@waw/plan-core`; re-exported so
 * the service remains the one import site callers already use.
 */
export {
  DEEP_ROWS,
  PLAIN_FEATURE_TEMPLATE,
  PLAN_TEMPLATES,
  QUICK_TEMPLATE,
  inferPlanKind,
  templateFor,
} from '@waw/plan-core'
import {
  PLAN_OBJECTIVE_MAX,
  readPlan,
  writePlan,
  type Plan,
  type PlanKind,
  type PlanStatus,
  type PlanWeight,
} from './store.js'
import { sessionKey, sessionLockPath, withLockFile } from '../session-file.js'
import {
  addTodo,
  deleteTodo,
  setPlanStatus,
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
  | { ok: true; plan: Plan | null; deleted?: number; cleared?: boolean }
  | { ok: false; error: string }

export interface PlanService {
  read(sessionId?: string): Promise<Plan | null>
  create(input: CreatePlanInput, sessionId?: string): Promise<PlanServiceResult>
  addTodo(input: AddTodoInput, sessionId?: string): Promise<PlanServiceResult>
  updateTodo(input: UpdateTodoInput, sessionId?: string): Promise<PlanServiceResult>
  deleteTodo(todoId: string, sessionId?: string): Promise<PlanServiceResult>
  setStatus(status: PlanStatus, sessionId?: string): Promise<PlanServiceResult>
  clear(sessionId?: string): Promise<PlanServiceResult>
}

export interface PlanServiceOptions {
  /**
   * Rows a capability module contributes for a FEATURE plan, or `null` for the
   * plain template. Read at CREATE time: the rows become part of the plan, so
   * switching the capability later changes only what NEW plans are built from.
   *
   * It receives the conversation because the contributor's answer is per
   * session — the spec tools only work on a local workspace, so a remote-bound
   * session gets the plain template even while the module is on.
   *
   * Absent means `null`: plan mode must not name a capability's tools unless
   * that capability says it is here.
   */
  featureSteps?: (sessionId?: string) => readonly TemplateRow[] | null | undefined
}

export function createPlanService(
  workspaceRoot: string,
  onChange?: PlanChange,
  options: PlanServiceOptions = {},
): PlanService {
  const read = (sessionId?: string): Promise<Plan | null> => readPlan(workspaceRoot, sessionId)
  const readLocked = (sessionId?: string): Promise<Plan | null> =>
    readPlan(workspaceRoot, sessionId, { locked: true })

  /**
   * Mutations read, then await the disk, then write. Two callers in that window
   * (the desktop route and a model tool call in the same run) both start from
   * the same plan and the later write erases the earlier one — a completed todo
   * silently flips back. One queue per session keeps the whole read→write span
   * exclusive without making different sessions wait on each other.
   */
  const queues = new Map<string, Promise<void>>()
  function serialized<T>(sessionId: string | undefined, run: () => Promise<T>): Promise<T> {
    const key = sessionKey(sessionId)
    const lockedRun = (): Promise<T> =>
      withLockFile(sessionLockPath(workspaceRoot, 'plans', sessionId), run)
    const previous = queues.get(key) ?? Promise.resolve()
    const next = previous.then(lockedRun, lockedRun)
    const tail = next.then(
      () => undefined,
      () => undefined,
    )
    queues.set(key, tail)
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key)
    })
    return next
  }

  const commit = async (plan: Plan, sessionId?: string): Promise<PlanServiceResult> => {
    await writePlan(workspaceRoot, plan, sessionId)
    onChange?.(plan, sessionId)
    return { ok: true, plan }
  }

  const mutate = async (
    operation: (plan: Plan) => PlanMutation,
    sessionId?: string,
  ): Promise<PlanServiceResult> => {
    const plan = await readLocked(sessionId)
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
    create(input, sessionId) {
      return serialized(sessionId, async (): Promise<PlanServiceResult> => {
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
          todos: buildTemplateTodos(kind, weight, options.featureSteps?.(sessionId)),
          planDir: `.waw/plans/${id}`,
          createdAt: now,
          updatedAt: now,
        }
        return commit(plan, sessionId)
      })
    },
    addTodo: (input, sessionId) =>
      serialized(sessionId, () => mutate((plan) => addTodo(plan, input), sessionId)),
    updateTodo: (input, sessionId) =>
      serialized(sessionId, () => mutate((plan) => updateTodo(plan, input), sessionId)),
    deleteTodo: (todoId, sessionId) =>
      serialized(sessionId, () => mutate((plan) => deleteTodo(plan, todoId), sessionId)),
    setStatus: (status, sessionId) =>
      serialized(sessionId, () => mutate((plan) => setPlanStatus(plan, status), sessionId)),
    clear(sessionId) {
      return serialized(sessionId, async (): Promise<PlanServiceResult> => {
        const plan = await readLocked(sessionId)
        if (!plan || plan.status === 'cleared') return { ok: true, plan: null, cleared: false }
        const cleared = { ...plan, status: 'cleared' as PlanStatus }
        await writePlan(workspaceRoot, cleared, sessionId)
        onChange?.(null, sessionId)
        return { ok: true, plan: null, cleared: true }
      })
    },
  }
}
