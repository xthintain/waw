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
 * Off hides `cmd::goal::get` / `cmd::goal::update`; the goal file is untouched.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { GOAL_TOOL_NAMES, goalTools } from './tools.js'
import { registerTools } from '../register-tools.js'

export const goalPlugin: BundledPlugin = {
  name: 'goal',
  summary: '会话目标（cmd::goal::*）：clarify → await confirm → active → complete',
  factory(api, host) {
    api.modules.declare({
      id: 'goal',
      summary:
        '会话 thread goal：澄清、确认、完成审计（cmd::goal::*）。关掉只是不再向模型提供这些工具；已有目标文件保留。',
      owns: { tools: [...GOAL_TOOL_NAMES] },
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
