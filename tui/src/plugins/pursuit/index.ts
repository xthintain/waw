/**
 * Pursuit: keeping a goal or plan moving after the model stops.
 *
 * WHY IT IS A PLUGIN
 *
 * "Should this session continue by itself?" is policy, not kernel. The web
 * runtime keeps it in `business/pursuit/`, and a user must be able to switch it
 * off — an auto-continuing agent that cannot be stopped is exactly the kind of
 * behaviour that belongs behind a visible module switch. It rides the
 * `continuation` seam, so with it off the loop is the old `queued || tool work`
 * rule.
 *
 * WHAT IT READS
 *
 * The session's goal and plan files under `<workspace>/.waw/`, written by the
 * `goal` / `plan` plugins. Reading them per round (rather than caching) means a
 * goal completed or paused by any surface takes effect on the next turn.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { ContinuationDecision, ContinuationInput } from '../../agent/pipelines.js'
import { decidePursuit } from './decide.js'
import { readGoal, readPlan, writeGoal } from '../plan-goal/store.js'

const PURSUIT_MODULE_ID = 'pursuit'

export const pursuitPlugin: BundledPlugin = {
  name: PURSUIT_MODULE_ID,
  summary: '目标/计划续跑（continuation）：active goal 审计+继续，plan 一次推进一步',
  factory(api, host) {
    api.modules.declare({
      id: PURSUIT_MODULE_ID,
      summary:
        'Pursuit：回合结束后读会话 goal/plan，active 时自动续跑（goal 审计↔继续交替，plan 只推当前 must-do，上限 30/40 轮）。关掉则模型停就不再自动继续。',
      owns: { pipelines: ['continuation'] },
    })
    const workspaceRoot = host.paths.workspaceRoot
    const inserted = api.modules.insertStage('continuation', {
      id: PURSUIT_MODULE_ID,
      stage: async (
        input: ContinuationInput,
        next: (i: ContinuationInput) => ContinuationDecision | Promise<ContinuationDecision>,
      ): Promise<ContinuationDecision> => {
        if (!api.modules.isEnabled(PURSUIT_MODULE_ID)) return next(input)
        // The nudge answers a model that STOPPED. A round that ran tools (or has
        // interjections waiting) is still working, and the runner continues it on
        // its own — web makes the same decision once per completed turn. Doing it
        // every round injected 49 nudges into one goal session, burned the
        // 30-round ceiling in minutes and left the capsule reading "异常暂停".
        if (input.toolCalls > 0 || input.queued) return next(input)
        const [goal, plan] = await Promise.all([
          readGoal(workspaceRoot, input.sessionId),
          readPlan(workspaceRoot, input.sessionId),
        ])
        // The runner supplies web's two counters; `round` is only a fallback for
        // a caller (a test, a future host) that runs the chain directly.
        const iteration = input.iteration ?? Math.max(0, input.round - 1)
        const step = decidePursuit({
          goal,
          plan,
          iteration,
          roundToolCalls: input.iterationToolCalls ?? input.toolCalls,
        })
        if (step.kind === 'goal') {
          // Persist BEFORE asking for another round: a crash between the two
          // would otherwise replay the same phase with a stale counter.
          await writeGoal(workspaceRoot, step.goal, input.sessionId)
          host.emit({ type: 'goal_updated', goal: step.goal }, input.sessionId)
          // Web reports the persisted count, and that is the one the ceiling
          // is measured against; a per-run nudge index would reset on resume.
          host.emit(
            { type: 'goal_iteration', iteration: step.goal.iterationCount },
            input.sessionId,
          )
          return { continue: true, inject: step.prompt }
        }
        if (step.kind === 'plan') return { continue: true, inject: step.prompt }
        if (step.pausedGoal) {
          await writeGoal(workspaceRoot, step.pausedGoal, input.sessionId)
          host.emit({ type: 'goal_updated', goal: step.pausedGoal }, input.sessionId)
        }
        // No pursuit: let the rest of the chain keep its ordinary stop rule
        // (queued interjections and tool work still continue the run).
        return next(input)
      },
    })
    if (!inserted.ok) {
      throw new Error(`pursuit stage could not be installed: ${inserted.reason ?? 'unknown'}`)
    }
  },
}
