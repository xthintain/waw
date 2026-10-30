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
import { readGoal, writeGoal, type Goal } from '../plan-goal/store.js'
import { registerTools } from '../register-tools.js'

/** What the goal capsule's buttons and other surfaces reach through `feed.moduleApi('goal')`. */
export interface GoalModuleApi {
  control(
    action: 'pause' | 'resume' | 'activate' | 'clear',
    sessionId?: string,
  ): Promise<Goal | null>
  read(sessionId?: string): Promise<Goal | null>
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
          const stored = await readGoal(root, sessionId)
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
          const resumed: Goal = {
            ...current,
            status: 'active',
            pursuitPhase: current.pursuitPhase ?? 'audit',
          }
          delete resumed.pauseReason
          await writeGoal(root, resumed, sessionId)
          host.emit({ type: 'goal_updated', goal: resumed }, sessionId)
          return resumed
        },
        async read(sessionId) {
          return readGoal(host.paths.workspaceRoot, sessionId)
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
