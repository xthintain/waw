/**
 * Plan mode: the session's TODO list, and the rule that only one item is current.
 *
 * It is a plugin because it owns state across turns: the plan survives on disk,
 * advances one TODO at a time, and “is plan mode on” is a question `/modules`
 * should be able to answer. Registered as loose `cmd::plan::*` tools it had no
 * owner, so the switch could not hide it and the web runtime's plan service had
 * no counterpart here.
 *
 * WHAT THE SWITCH MEANS
 *
 * Off hides the five `cmd::plan::*` tools. Existing plan files stay where they
 * are — the Plan UI still reads them — and switching back on re-offers the tools
 * against the same plan.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { PLAN_TOOL_NAMES, planTools } from './tools.js'
import { registerTools } from '../register-tools.js'

export const planPlugin: BundledPlugin = {
  name: 'plan',
  summary: '计划模式（cmd::plan::*）：有序必须完成 TODO，一次推进一项',
  factory(api, host) {
    api.modules.declare({
      id: 'plan',
      summary:
        '计划模式：有序 must-complete TODO，只推进 currentTodo（cmd::plan::*）。关掉只是不再向模型提供这些工具；已有计划文件保留。',
      owns: { tools: [...PLAN_TOOL_NAMES] },
    })
    const registered = registerTools(
      host,
      planTools(host.paths.workspaceRoot, (plan, sessionId) =>
        host.emit({ type: 'plan_updated', plan }, sessionId),
      ),
    )
    if (!registered.ok) {
      throw new Error(`plan tools could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      for (const name of PLAN_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
