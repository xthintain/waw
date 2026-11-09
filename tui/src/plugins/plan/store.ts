/**
 * A session's plan file: `<workspace>/.waw/plans/<sessionId>.json`.
 *
 * The Plan schema and its invariants live in `@waw/plan-core`; this file only
 * re-exports them and owns the disk half. Goal state has its own store now —
 * they shared a module once, which meant a change to one layout pulled the
 * other along.
 *
 * `planDir` is a mirror, not the truth: the session file is authoritative, and
 * `<planDir>/{meta,todos}.json` is kept so an older reader (and the web runtime
 * during migration) can still find the plan. Each mirror file is written
 * atomically too.
 */
import type { Plan } from '@waw/plan-core'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJsonQuarantining, sessionFilePath, writeJsonAtomic } from '../session-file.js'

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

export function planFilePath(workspaceRoot: string, id?: string): string {
  return sessionFilePath(workspaceRoot, 'plans', id)
}

export async function readPlan(workspaceRoot: string, id?: string): Promise<Plan | null> {
  return readJsonQuarantining<Plan>(planFilePath(workspaceRoot, id))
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

export async function writePlan(workspaceRoot: string, plan: Plan): Promise<void> {
  plan.updatedAt = new Date().toISOString()
  await writeJsonAtomic(planFilePath(workspaceRoot, plan.sessionId), plan)
  // Web keeps the authoritative copy in .waw/plans/<id>/; mirror the layout so
  // planDir points at a directory that actually exists. Each file is atomic too:
  // a reader (or a crash) must not see a truncated todos.json beside a complete
  // meta.json and conclude the plan changed shape.
  const dir = join(workspaceRoot, plan.planDir)
  await writeJsonAtomic(join(dir, 'meta.json'), {
    id: plan.id,
    sessionId: plan.sessionId,
    kind: plan.kind,
    ...(plan.weight ? { weight: plan.weight } : {}),
    title: plan.title,
    objective: plan.objective,
    status: plan.status,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  })
  await writeJsonAtomic(join(dir, 'todos.json'), plan.todos)
}
