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
import type { TemplateRow } from '@waw/plan-core'
import type { BundledPlugin } from '../../plugin/bundled.js'
import { PLAN_TOOL_NAMES, planTools } from './tools.js'
import { createPlanNudgeStage } from './nudge.js'
import { createPlanService } from './service.js'
import { registerTools } from '../register-tools.js'
import { getRemoteWorkspace } from '../../agent/session-workspace.js'

/**
 * The one thing plan mode wants from the spec module — declared here rather
 * than imported from it, so the two plugins stay independent: either can be
 * unloaded without the other failing to compile, and the shape they share is
 * plan-core's `TemplateRow`.
 */
interface PlanStepsProvider {
  planSteps(): readonly TemplateRow[]
}

export const planPlugin: BundledPlugin = {
  name: 'plan',
  summary: '计划模式（cmd::plan::*）：有序必须完成 TODO，一次推进一项',
  factory(api, host) {
    // The module's `api` is the same service the model tools use. The host's
    // `/plan/*` routes reach it through `feed.moduleApi('plan')`, so a UI edit
    // and a model edit share one set of invariants and one `plan_updated` emit.
    const service = createPlanService(
      host.paths.workspaceRoot,
      (plan, sessionId) => host.emit({ type: 'plan_updated', plan }, sessionId),
      // A feature plan's rows name spec::* tools and waw-spec-* books, which
      // only exist while the spec module is on — and `spec::*` refuses every
      // call on a remote workspace. Both cases fall back to plan-core's plain
      // six-step template instead of a plan whose every row is a dead end.
      {
        featureSteps: (sessionId) =>
          api.modules.isEnabled('spec') && !getRemoteWorkspace(sessionId)
            ? (api.modules.get<PlanStepsProvider>('spec')?.planSteps() ?? null)
            : null,
      },
    )
    api.modules.declare({
      id: 'plan',
      summary:
        '计划模式：有序 must-complete TODO，只推进 currentTodo（cmd::plan::*）。关掉只是不再向模型提供这些工具；已有计划文件保留。',
      owns: { tools: [...PLAN_TOOL_NAMES], pipelines: ['toolCall'] },
      api: service,
    })
    // Non-blocking nudge when a file changes with no active plan. Installed under
    // the module's own id so the loader takes it back on unload and
    // `owns.pipelines` explains what it belongs to.
    const nudge = createPlanNudgeStage(host.paths.workspaceRoot)
    const inserted = api.modules.insertStage('toolCall', { id: 'plan', stage: nudge.stage })
    if (!inserted.ok) {
      throw new Error(`plan toolCall stage could not be installed: ${inserted.reason ?? 'unknown'}`)
    }
    const registered = registerTools(host, planTools(service))
    if (!registered.ok) {
      throw new Error(`plan tools could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      for (const name of PLAN_TOOL_NAMES) host.tools.unregister(name)
    }
  },
}
