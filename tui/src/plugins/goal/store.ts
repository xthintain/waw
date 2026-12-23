/**
 * A session's thread goal: `<workspace>/.waw/goals/<sessionId>.json`.
 *
 * Goal is deliberately not part of plan-core: it shares the `.waw/` directory
 * and the per-session file durability rules with Plan, not its schema or
 * invariants. Keeping the type here is what lets the goal plugin load (and be
 * switched off) without the plan module.
 */
import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  readJsonQuarantining,
  sessionFilePath,
  sessionKey,
  sessionLockPath,
  withLockFile,
  writeJsonAtomic,
} from '../session-file.js'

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

function normalizeWorkspaceKey(workspaceRoot: string): string {
  const resolved = resolve(workspaceRoot)
  if (process.platform === 'win32') {
    let normalized = resolved.replace(/\//g, '\\').toLowerCase()
    while (normalized.length > 3 && normalized.endsWith('\\')) {
      normalized = normalized.slice(0, -1)
    }
    return normalized
  }
  return resolved
}

const goalQueues = new Map<string, Promise<void>>()

/**
 * Serialize goal read→decide→write across both concurrent in-process callers
 * (tools, goal module API, pursuit stage) and separate OS processes (Rust
 * `waw-tools` sidecar) via a per-(workspace, session) queue + lockfile.
 */
export function withGoalLock<T>(
  workspaceRoot: string,
  sessionId: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const key = `${normalizeWorkspaceKey(workspaceRoot)}\0${sessionKey(sessionId)}`
  const lockedRun = (): Promise<T> =>
    withLockFile(sessionLockPath(workspaceRoot, 'goals', sessionId), fn)
  const previous = goalQueues.get(key) ?? Promise.resolve()
  const next = previous.then(lockedRun, lockedRun)
  const tail = next.then(
    () => undefined,
    () => undefined,
  )
  goalQueues.set(key, tail)
  void tail.then(() => {
    if (goalQueues.get(key) === tail) goalQueues.delete(key)
  })
  return next
}

export function goalFilePath(workspaceRoot: string, id?: string): string {
  return sessionFilePath(workspaceRoot, 'goals', id)
}

export async function readGoal(
  workspaceRoot: string,
  id?: string,
  opts?: { locked?: boolean },
): Promise<Goal | null> {
  return readJsonQuarantining<Goal>(goalFilePath(workspaceRoot, id), {
    lockPath: sessionLockPath(workspaceRoot, 'goals', id),
    locked: opts?.locked,
  })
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
    const sessionId = name.slice(0, -'.json'.length)
    const goal = await readJsonQuarantining<Goal>(join(dir, name), {
      lockPath: sessionLockPath(workspaceRoot, 'goals', sessionId),
    })
    // Same as listPlans: one unreadable file must not hide the rest.
    if (!goal || goal.status === 'cleared' || typeof goal.objective !== 'string') continue
    rows.push({ sessionId, goal })
  }
  return rows
}

export async function writeGoal(workspaceRoot: string, goal: Goal, id?: string): Promise<void> {
  goal.updatedAt = new Date().toISOString()
  await writeJsonAtomic(goalFilePath(workspaceRoot, id), goal)
}
