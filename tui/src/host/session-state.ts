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
 * `context_stats` snapshots; plans, goals and report blocks belong in the same
 * place. Frames
 * are written to the connecting client only (not into the replay buffer): they
 * are a snapshot, not something that happened.
 */
import type { DesignTree } from '@waw/shared-types'
import type { AgentEvent } from '../feed/events.js'
import { listDesignTrees } from '../plugins/design-tree/store.js'
import { listGoals } from '../plugins/goal/store.js'
import { listPlans } from '../plugins/plan/store.js'
import { listReportFiles } from '../report/store.js'
import { displayOrder } from '../report/service.js'
import { listSuggestions } from '../suggest/store.js'

/**
 * One frame per persisted plan, goal and report block, addressed to its session.
 *
 * `readDesign` is the design-tree module's service when it is enabled. The
 * service repairs a `running` verification whose run died with a previous
 * process; the raw store would replay "验证中" on every reconnect and leave the
 * pane unable to verify or close. Without the module (or under test) the files
 * are read as they are.
 */
export async function sessionStateFrames(
  workspaceRoot: string,
  readDesign?: (sessionId: string) => Promise<DesignTree | null>,
): Promise<AgentEvent[]> {
  const [plans, goals, designTrees, reports, suggestions] = await Promise.all([
    listPlans(workspaceRoot),
    listGoals(workspaceRoot),
    listDesignTrees(workspaceRoot),
    listReportFiles(workspaceRoot),
    listSuggestions(workspaceRoot),
  ])
  const frames: AgentEvent[] = []
  for (const plan of plans) {
    frames.push({ type: 'plan_updated', sessionId: plan.sessionId, plan })
  }
  for (const row of goals) {
    frames.push({ type: 'goal_updated', sessionId: row.sessionId, goal: row.goal })
  }
  // The design tree is conversation state like the plan: a reconnecting client
  // must receive the whole tree, or the pane comes back blank after a restart.
  const resolvedDesign = await Promise.all(
    designTrees.map(async (tree) => (readDesign ? await readDesign(tree.sessionId) : tree)),
  )
  for (const tree of resolvedDesign) {
    if (tree) frames.push({ type: 'design_tree_updated', sessionId: tree.sessionId, tree })
  }
  // One frame per block: the pane upserts by id, so a reconnect and a live
  // update take the same path.
  for (const row of reports) {
    for (const report of displayOrder(row.reports)) {
      // The block is stored per file, so the row (not the block) knows the
      // conversation. Stamp it on the block too: a client parsing frames on
      // their own terms must not have to remember where one frame's id lives.
      frames.push({
        type: 'report_updated',
        sessionId: row.sessionId,
        report: { ...report, sessionId: row.sessionId },
      })
    }
  }
  // The end-of-turn choices are one slot per conversation, replaced on every
  // new turn and cleared when the user replies — so a snapshot carries at most
  // one frame each, and the client keeps the last one it saw.
  for (const row of suggestions) {
    frames.push({ type: 'suggestions', sessionId: row.sessionId, suggestion: row.suggestion })
  }
  return frames
}
