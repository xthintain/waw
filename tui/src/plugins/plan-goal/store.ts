/**
 * The paths a session's plan and goal live at, and the atomic JSON I/O for them.
 *
 * The Plan SCHEMA and its invariants now live in `@waw/plan-core` (which in turn
 * takes the wire shape from `@waw/shared-types`). This file re-exports them so
 * existing imports keep working; Goal stays here because it shares only the
 * `.waw/` directory with Plan, not its schema.
 */
import type { Plan } from '@waw/plan-core'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type {
  Plan,
  PlanKind,
  PlanStage,
  PlanStatus,
  PlanTodo,
  PlanTodoKind,
  PlanTodoStatus,
  PlanWeight,
} from '@waw/plan-core'
export { PLAN_OBJECTIVE_MAX, PLAN_WEIGHTS } from '@waw/plan-core'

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

/**
 * Read and parse a JSON file, quarantining one we cannot parse.
 *
 * A missing file is normal (this session has no plan/goal yet). A file that
 * exists but does not parse is evidence — a crash mid-write, a hand edit, or a
 * file from another program — and returning `null` alone made the state silently
 * vanish while the next write erased the only copy. Renaming it beside the
 * original keeps that evidence and lets the session continue with "no state".
 */
async function readJsonQuarantining<T>(file: string): Promise<T | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    return JSON.parse(text) as T
  } catch {
    await rename(file, `${file}.corrupt-${Date.now()}`).catch(() => {
      /* quarantine is best-effort; never fail the read because of it */
    })
    return null
  }
}

/** Write through a sibling temp file, so a reader never sees a half file. */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(join(file, '..'), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

export async function readPlan(workspaceRoot: string, id?: string): Promise<Plan | null> {
  return readJsonQuarantining<Plan>(planFile(workspaceRoot, id))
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
    const plan = await readJsonQuarantining<Plan>(join(dir, name))
    // A half-written or foreign file is not a plan; skip it rather than failing
    // the whole snapshot.
    if (!plan || plan.status === 'cleared' || !Array.isArray(plan.todos)) continue
    plans.push({
      ...plan,
      sessionId:
        typeof plan.sessionId === 'string' && plan.sessionId
          ? plan.sessionId
          : name.slice(0, -'.json'.length),
    })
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
    const goal = await readJsonQuarantining<Goal>(join(dir, name))
    // Same as listPlans: one unreadable file must not hide the rest.
    if (!goal || goal.status === 'cleared' || typeof goal.objective !== 'string') continue
    rows.push({ sessionId: name.slice(0, -'.json'.length), goal })
  }
  return rows
}

export async function writePlan(workspaceRoot: string, plan: Plan): Promise<void> {
  const file = planFile(workspaceRoot, plan.sessionId)
  plan.updatedAt = new Date().toISOString()
  await writeJsonAtomic(file, plan)
  // Web keeps the authoritative copy in .waw/plans/<id>/; mirror the layout so
  // planDir points at a directory that actually exists. Each file is atomic too:
  // a reader (or a crash) must not see a truncated todos.json beside a complete
  // meta.json and conclude the plan changed shape.
  const dir = join(workspaceRoot, plan.planDir)
  await writeJsonAtomic(join(dir, 'meta.json'), {
    id: plan.id,
    sessionId: plan.sessionId,
    kind: plan.kind,
    title: plan.title,
    objective: plan.objective,
    status: plan.status,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  })
  await writeJsonAtomic(join(dir, 'todos.json'), plan.todos)
}

export async function readGoal(workspaceRoot: string, id?: string): Promise<Goal | null> {
  return readJsonQuarantining<Goal>(goalFile(workspaceRoot, id))
}

export async function writeGoal(workspaceRoot: string, goal: Goal, id?: string): Promise<void> {
  goal.updatedAt = new Date().toISOString()
  await writeJsonAtomic(goalFile(workspaceRoot, id), goal)
}
