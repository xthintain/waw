/**
 * A session's thread goal: `<workspace>/.waw/goals/<sessionId>.json`.
 *
 * Goal is deliberately not part of plan-core: it shares the `.waw/` directory
 * and the per-session file durability rules with Plan, not its schema or
 * invariants. Keeping the type here is what lets the goal plugin load (and be
 * switched off) without the plan module.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJsonQuarantining, sessionFilePath, writeJsonAtomic } from '../session-file.js'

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

export function goalFilePath(workspaceRoot: string, id?: string): string {
  return sessionFilePath(workspaceRoot, 'goals', id)
}

export async function readGoal(workspaceRoot: string, id?: string): Promise<Goal | null> {
  return readJsonQuarantining<Goal>(goalFilePath(workspaceRoot, id))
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

export async function writeGoal(workspaceRoot: string, goal: Goal, id?: string): Promise<void> {
  goal.updatedAt = new Date().toISOString()
  await writeJsonAtomic(goalFilePath(workspaceRoot, id), goal)
}
