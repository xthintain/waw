/**
 * The on-disk shape of a session's plan and goal, and the paths they live at.
 *
 * Shared by two plugins (`plan`, `goal`) because they are two switches over one
 * store: the product keeps both under the workspace's `.waw/`, and neither ever
 * reads the other's file. Keeping the types here is what lets one plugin be
 * switched off without dragging the other's schema with it.
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type PlanTodoStatus = 'pending' | 'in_progress' | 'completed' | 'skipped'
export type PlanKind = 'project' | 'feature' | 'problem'
export type PlanStatus = 'active' | 'paused' | 'done' | 'cleared'

/**
 * How much planning the task deserves. `kind` chooses WHICH template, `weight`
 * chooses how much of it survives: a config toggle and a data migration are both
 * `feature`-shaped, but only one of them needs impact analysis and a rollback.
 *
 * Optional so plans written before this field existed keep loading; absent means
 * `standard`, the behaviour every plan had until now.
 */
export type PlanWeight = 'quick' | 'standard' | 'deep'
export const PLAN_WEIGHTS: readonly PlanWeight[] = ['quick', 'standard', 'deep']
/** 可执行任务，或承载子项的子计划分组（状态由子项推导）。 */
export type PlanTodoKind = 'task' | 'group'

/**
 * The three stages every todo moves through: understand, change, prove.
 *
 * Optional on a todo so plans written before this field existed — and plans the
 * web runtime writes, which share this file layout but not this schema — keep
 * loading unchanged. `stageOfTodo` in `plugins/plan/stages.ts` derives the stage
 * from `scaffoldStep` when it is absent.
 */
export type PlanStage = 'locate' | 'implement' | 'verify'

export type PlanTodo = {
  id: string
  order: number
  title: string
  mustComplete: boolean
  status: PlanTodoStatus
  scaffoldStep: string
  detailAnchor: string
  stage?: PlanStage
  /** 父项 id；省略 = 顶层。旧计划没有嵌套。 */
  parentId?: string
  /** `task`（默认）或 `group`（子计划分组，本身不推进）。 */
  kind?: PlanTodoKind
}

export type Plan = {
  id: string
  sessionId: string
  kind: PlanKind
  /** Absent on plans written before weights existed; read it as `standard`. */
  weight?: PlanWeight
  title: string
  objective: string
  status: PlanStatus
  todos: PlanTodo[]
  planDir: string
  createdAt: string
  updatedAt: string
}

export type GoalStatus =
  'clarifying' | 'awaiting_confirm' | 'active' | 'paused' | 'interrupted' | 'complete' | 'cleared'

/** Web's pursuit loop alternates audit → continue; the TUI mirrors the names. */
export type GoalPursuitPhase = 'clarify' | 'audit' | 'continue'

export type GoalPauseReason = 'user' | 'interrupt' | 'disconnect' | 'max_iterations'

/** Mirrors shared-types SessionGoal (web returns this object verbatim). */
export type Goal = {
  objective: string
  status: GoalStatus
  startedAt: string
  updatedAt: string
  tokensUsed: number
  timeUsedSeconds: number
  tokenBudget?: number
  iterationCount: number
  clarifiedObjective?: string
  pursuitPhase?: GoalPursuitPhase
  pauseReason?: GoalPauseReason
}

export const PLAN_OBJECTIVE_MAX = 4000

/**
 * Session ids are UUIDs; fall back to 'current' when a handler is invoked
 * outside a run (tests, a slash command) or the id is not path-safe.
 */
export function sessionKey(id?: string): string {
  return id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
}

const planFile = (workspaceRoot: string, id?: string): string =>
  join(workspaceRoot, '.waw', 'plans', `${sessionKey(id)}.json`)

const goalFile = (workspaceRoot: string, id?: string): string =>
  join(workspaceRoot, '.waw', 'goals', `${sessionKey(id)}.json`)

export async function readPlan(workspaceRoot: string, id?: string): Promise<Plan | null> {
  try {
    return JSON.parse(await readFile(planFile(workspaceRoot, id), 'utf8')) as Plan
  } catch {
    return null
  }
}

/**
 * Every persisted plan, one per session.
 *
 * The host reads these when a client connects: the plan lives on disk, but the
 * desktop's panel only ever heard live `plan_updated` frames, so a restarted
 * app (a new webview, an empty cache) showed nothing until the model touched
 * the plan again. Cleared plans are omitted — they are not a state to restore.
 */
export async function listPlans(workspaceRoot: string): Promise<Plan[]> {
  const dir = join(workspaceRoot, '.waw', 'plans')
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const plans: Plan[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const plan = JSON.parse(await readFile(join(dir, name), 'utf8')) as Plan
      if (!plan || plan.status === 'cleared' || !Array.isArray(plan.todos)) continue
      plans.push({
        ...plan,
        sessionId:
          typeof plan.sessionId === 'string' && plan.sessionId
            ? plan.sessionId
            : name.slice(0, -'.json'.length),
      })
    } catch {
      // A half-written or foreign file is not a plan; skip it rather than
      // failing the whole snapshot.
    }
  }
  return plans
}

/** Every persisted goal, paired with the session its file is named after. */
export async function listGoals(
  workspaceRoot: string,
): Promise<Array<{ sessionId: string; goal: Goal }>> {
  const dir = join(workspaceRoot, '.waw', 'goals')
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const rows: Array<{ sessionId: string; goal: Goal }> = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const goal = JSON.parse(await readFile(join(dir, name), 'utf8')) as Goal
      if (!goal || goal.status === 'cleared' || typeof goal.objective !== 'string') continue
      rows.push({ sessionId: name.slice(0, -'.json'.length), goal })
    } catch {
      // Same as listPlans: one unreadable file must not hide the rest.
    }
  }
  return rows
}

export async function writePlan(workspaceRoot: string, plan: Plan): Promise<void> {
  const file = planFile(workspaceRoot, plan.sessionId)
  await mkdir(join(file, '..'), { recursive: true })
  plan.updatedAt = new Date().toISOString()
  await writeFile(file, JSON.stringify(plan, null, 2), 'utf8')
  // Web keeps the authoritative copy in .waw/plans/<id>/; mirror the layout so
  // planDir points at a directory that actually exists.
  const dir = join(workspaceRoot, plan.planDir)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'meta.json'),
    JSON.stringify(
      {
        id: plan.id,
        sessionId: plan.sessionId,
        kind: plan.kind,
        title: plan.title,
        objective: plan.objective,
        status: plan.status,
        createdAt: plan.createdAt,
        updatedAt: plan.updatedAt,
      },
      null,
      2,
    ),
    'utf8',
  )
  await writeFile(join(dir, 'todos.json'), JSON.stringify(plan.todos, null, 2), 'utf8')
}

export async function readGoal(workspaceRoot: string, id?: string): Promise<Goal | null> {
  try {
    return JSON.parse(await readFile(goalFile(workspaceRoot, id), 'utf8')) as Goal
  } catch {
    return null
  }
}

export async function writeGoal(workspaceRoot: string, goal: Goal, id?: string): Promise<void> {
  const file = goalFile(workspaceRoot, id)
  goal.updatedAt = new Date().toISOString()
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, JSON.stringify(goal, null, 2), 'utf8')
}
