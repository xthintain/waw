/**
 * The per-session state a client needs the moment it connects.
 *
 * Plans and goals live on disk (`.waw/plans/<sessionId>.json` and
 * `.waw/goals/<sessionId>.json`) and only reach a client through live
 * `plan_updated` / `goal_updated` frames. That is enough while a connection
 * lives, and wrong the moment one starts: the desktop's caches are in memory,
 * so closing the app, reloading the webview, or opening a conversation whose
 * plan was written before this process started all left the panel blank — the
 * model still had its plan, the UI had never heard of it.
 *
 * The host already answers a fresh connection with `metrics` and
 * `context_stats` snapshots; plans and goals belong in the same place. Frames
 * are written to the connecting client only (not into the replay buffer): they
 * are a snapshot, not something that happened.
 */
import type { AgentEvent } from '../feed/events.js'
import { listGoals, listPlans } from '../plugins/plan-goal/store.js'

/** One frame per persisted plan and goal, addressed to its own session. */
export async function sessionStateFrames(workspaceRoot: string): Promise<AgentEvent[]> {
  const [plans, goals] = await Promise.all([listPlans(workspaceRoot), listGoals(workspaceRoot)])
  const frames: AgentEvent[] = []
  for (const plan of plans) {
    frames.push({ type: 'plan_updated', sessionId: plan.sessionId, plan })
  }
  for (const row of goals) {
    frames.push({ type: 'goal_updated', sessionId: row.sessionId, goal: row.goal })
  }
  return frames
}
