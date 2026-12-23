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
import { lstatSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { resolvePathAgainstRoots } from '../../agent/tools/resolve-path.js'
import {
  readJsonQuarantining,
  sessionFilePath,
  sessionLockPath,
  writeJsonAtomic,
} from '../session-file.js'

const WIN_DRIVE_PREFIX = /^[a-zA-Z]:/
const WIN_UNC_PREFIX = /^[\\/]{2}/
const SAFE_PLAN_ID = /^[a-zA-Z0-9_-]{1,64}$/

function rejectSymlink(target: string): void {
  try {
    if (lstatSync(target).isSymbolicLink()) {
      throw new Error(`拒绝通过符号链接写入：${target}`)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return
    throw err
  }
}

function rejectNonDirIfExists(target: string): void {
  try {
    const st = lstatSync(target)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`非法的 planDir（不是普通目录）：${target}`)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return
    throw err
  }
}

function fencePlanDir(workspaceRoot: string, planDir: string): string {
  if (typeof planDir !== 'string' || !planDir || !planDir.trim() || planDir.includes('\0')) {
    throw new Error(`非法的 planDir：${String(planDir)}`)
  }
  if (
    isAbsolute(planDir) ||
    planDir.startsWith('/') ||
    planDir.startsWith('\\') ||
    WIN_DRIVE_PREFIX.test(planDir) ||
    WIN_UNC_PREFIX.test(planDir)
  ) {
    throw new Error(`非法的 planDir（不允许绝对/盘符/UNC 路径）：${planDir}`)
  }
  const normalized = planDir.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`非法的 planDir（不允许 .. 路径段）：${planDir}`)
  }
  if (
    segments.length !== 3 ||
    segments[0] !== '.waw' ||
    segments[1] !== 'plans' ||
    !SAFE_PLAN_ID.test(segments[2]!)
  ) {
    throw new Error(`非法的 planDir（必须匹配 .waw/plans/<id>）：${planDir}`)
  }
  rejectSymlink(join(workspaceRoot, '.waw'))
  rejectSymlink(join(workspaceRoot, '.waw', 'plans'))
  const fenced = resolvePathAgainstRoots(workspaceRoot, normalized)
  if (!fenced.ok) throw new Error(`非法的 planDir：${fenced.reason}`)
  rejectNonDirIfExists(fenced.path)
  rejectSymlink(join(fenced.path, 'meta.json'))
  rejectSymlink(join(fenced.path, 'todos.json'))
  return fenced.path
}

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

export async function readPlan(
  workspaceRoot: string,
  id?: string,
  opts?: { locked?: boolean },
): Promise<Plan | null> {
  return readJsonQuarantining<Plan>(planFilePath(workspaceRoot, id), {
    lockPath: sessionLockPath(workspaceRoot, 'plans', id),
    locked: opts?.locked,
  })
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
    const sessionId = name.slice(0, -'.json'.length)
    const plan = await readJsonQuarantining<Plan>(join(dir, name), {
      lockPath: sessionLockPath(workspaceRoot, 'plans', sessionId),
    })
    // A half-written or foreign file is not a plan; skip it rather than failing
    // the whole snapshot.
    if (!plan || plan.status === 'cleared' || !Array.isArray(plan.todos)) continue
    plans.push({
      ...plan,
      sessionId: typeof plan.sessionId === 'string' && plan.sessionId ? plan.sessionId : sessionId,
    })
  }
  return plans
}

export async function writePlan(
  workspaceRoot: string,
  plan: Plan,
  sessionId?: string,
): Promise<void> {
  const dir = fencePlanDir(workspaceRoot, plan.planDir)
  plan.updatedAt = new Date().toISOString()
  // Web keeps the authoritative copy in .waw/plans/<id>/; mirror the layout so
  // planDir points at a directory that actually exists. Write mirrors BEFORE
  // committing the authoritative session file so a mirror write failure never
  // mutates the session file out of sync.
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
  await writeJsonAtomic(planFilePath(workspaceRoot, sessionId ?? plan.sessionId), plan)
}
