/**
 * The thread goal: what this session is for, and whether it is done.
 *
 * Separate from `plan` on purpose. A goal is a single objective with a status
 * (`clarifying` → `awaiting_confirm` → `active` → `complete`); a plan is an
 * ordered list. They are stored in different files, and a user may reasonably
 * want the goal loop without plan mode.
 *
 * WHAT THE SWITCH MEANS
 *
 * Off hides `cmd::goal::*`; the goal file is untouched.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { GOAL_TOOL_NAMES, goalTools } from './tools.js'
import { readGoal, withGoalLock, writeGoal, type Goal } from './store.js'
import { registerTools } from '../register-tools.js'

/** What the goal capsule's buttons and other surfaces reach through `feed.moduleApi('goal')`. */
export interface GoalModuleApi {
  control(
    action: 'pause' | 'resume' | 'activate' | 'clear',
    sessionId?: string,
  ): Promise<Goal | null>
  read(sessionId?: string): Promise<Goal | null>
  /**
   * Seed a goal the moment the person asks for one (`/goal <objective>`).
   *
   * Clarification is the model's turn but the STATE is not: waiting for
   * `cmd::goal::update` meant a goal had no record until the model reached that
   * tool, so the capsule that is supposed to show "clarifying" had nothing to
   * draw. An objective that already has a live goal is left alone — a second
   * `/goal` must not clobber a running loop.
   */
  set(objective: string, sessionId?: string): Promise<Goal | null>
  /**
   * A run for this session ended while the goal was still live (web's
   * `markInterrupted`). The goal loop stops here, so the capsule must say so
   * instead of polling an `active` goal that nothing is driving.
   */
  markInterrupted(
    reason: 'interrupt' | 'disconnect' | 'max_iterations',
    sessionId?: string,
  ): Promise<Goal | null>
}

export const goalPlugin: BundledPlugin = {
  name: 'goal',
  summary: '会话目标（cmd::goal::*）：clarify → await confirm → active → complete',
  factory(api, host) {
    api.modules.declare({
      id: 'goal',
      summary:
        '会话 thread goal：澄清、确认、完成审计（cmd::goal::*）。关掉只是不再向模型提供这些工具；已有目标文件保留。',
      owns: { tools: [...GOAL_TOOL_NAMES] },
      api: {
        async control(action, sessionId) {
          const root = host.paths.workspaceRoot
          return withGoalLock(root, sessionId, async () => {
            const stored = await readGoal(root, sessionId, { locked: true })
            const current = stored && stored.status !== 'cleared' ? stored : null
            if (action === 'clear') {
              if (!current) return null
              const cleared: Goal = { ...current, status: 'cleared' }
              await writeGoal(root, cleared, sessionId)
              host.emit({ type: 'goal_updated', goal: cleared }, sessionId)
              return null
            }
            if (action === 'pause') {
              if (!current || current.status === 'paused' || current.status === 'complete')
                return current
              const paused: Goal = { ...current, status: 'paused', pauseReason: 'user' }
              await writeGoal(root, paused, sessionId)
              host.emit({ type: 'goal_updated', goal: paused }, sessionId)
              return paused
            }
            // resume | activate
            if (!current || current.status === 'complete' || current.status === 'cleared')
              return current
            // Web's resume branch: while the goal is still being clarified, "keep
            // going" means asking for the clarify turn again — the objective is not
            // confirmed yet, so activating it would let pursuit drive an unapproved
            // goal. The route starts the clarify prompt off this unchanged status.
            if (current.status === 'clarifying') return current
            const resumed: Goal = {
              ...current,
              status: 'active',
              // Web's `activateForResume`: a just-confirmed goal restarts at the
              // clarify phase so the first continuation is an audit, not a
              // second "keep going" on top of the pursue prompt.
              pursuitPhase:
                current.status === 'awaiting_confirm' ? 'clarify' : current.pursuitPhase,
            }
            delete resumed.pauseReason
            await writeGoal(root, resumed, sessionId)
            host.emit({ type: 'goal_updated', goal: resumed }, sessionId)
            return resumed
          })
        },
        async read(sessionId) {
          return readGoal(host.paths.workspaceRoot, sessionId)
        },
        async set(objective, sessionId) {
          const root = host.paths.workspaceRoot
          const text = objective.trim()
          if (!text) return null
          return withGoalLock(root, sessionId, async () => {
            // Web's `setObjective`: a typed `/goal <objective>` replaces whatever
            // came before. Resuming an interrupted goal is `/goal resume`, which is
            // a different command — silently keeping the old objective made the new
            // one vanish.
            const now = new Date().toISOString()
            const goal: Goal = {
              objective: text,
              status: 'clarifying',
              startedAt: now,
              updatedAt: now,
              tokensUsed: 0,
              timeUsedSeconds: 0,
              iterationCount: 0,
              pursuitPhase: 'clarify',
            }
            await writeGoal(root, goal, sessionId)
            host.emit({ type: 'goal_updated', goal }, sessionId)
            return goal
          })
        },
        async markInterrupted(reason, sessionId) {
          const root = host.paths.workspaceRoot
          return withGoalLock(root, sessionId, async () => {
            const stored = await readGoal(root, sessionId, { locked: true })
            if (!stored) return null
            // Only an `active` goal can stall: it is the only status pursuit drives,
            // so a turn ending with it still active means nothing will continue it.
            // A `clarifying` goal ends its turn by design (it hands the clarified
            // objective to the confirm button), and marking that 异常暂停 — as web's
            // `markInterrupted` does — turned every ordinary clarify turn, and every
            // model that ended one without calling `cmd::goal::update`, into a stall.
            if (stored.status !== 'active') return stored
            const stalled: Goal = { ...stored, status: 'interrupted', pauseReason: reason }
            await writeGoal(root, stalled, sessionId)
            host.emit({ type: 'goal_updated', goal: stalled }, sessionId)
            return stalled
          })
        },
      } satisfies GoalModuleApi,
    })
    const registered = registerTools(
      host,
      goalTools(host.paths.workspaceRoot, (goal, sessionId) =>
        host.emit({ type: 'goal_updated', goal }, sessionId),
      ),
    )
    if (!registered.ok) {
      throw new Error(`goal tools could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      for (const name of GOAL_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
