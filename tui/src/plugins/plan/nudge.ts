/**
 * The one-line reminder that fires when a file changes without an active plan.
 *
 * The method asks the model to JUDGE whether a task needs a plan; a one-shot
 * edit may legitimately have none. This hint is the cheapest way to make the
 * omission visible if the work turns out to be multi-step — without turning
 * planning into a gate, which would block work the user asked for because the
 * model forgot a bookkeeping step.
 *
 * Non-blocking by construction: the call has already run, its result is only
 * annotated, `isError` is never set, and the hint fires at most ONCE per session
 * (a per-edit reminder would be the nagging that gets prompts ignored).
 *
 * Lives on the executor's `toolCall` pipeline, owned by the plan module
 * (`owns.pipelines`), so switching plan off removes the hint with the tools —
 * there is no reverse dependency from the fs tools to plugin state.
 */
import type { CallToolResult } from '../../agent/types.js'
import type { ToolCall } from '../../agent/tool-executor.js'
import type { ChainStage } from '../../plugin/module-handle.js'
import { readPlan } from '../plan-goal/store.js'

/**
 * Tools that change files. Mirrors the executor's own write/patch sets, which it
 * uses for the edit ledger — a different question ("what was written"), so the
 * two stay separate rather than one importing the other's private constant.
 */
const MUTATING_FILE_TOOLS: ReadonlySet<string> = new Set([
  'cmd::apply_patch',
  'fs::apply_patch',
  'fs::write_file',
  'write',
  'create_file',
  'fs::create_file',
])

export const NO_PLAN_HINT =
  '[建议] 这次文件改动没有建计划；如果后续还要多步推进或需要回滚，可用 cmd::plan::create 记录进度。'

export interface PlanNudge {
  stage: ChainStage<ToolCall, Promise<CallToolResult>>
  /** Forget the "already nudged" mark (tests, or a session that restarted). */
  reset(): void
}

export function createPlanNudgeStage(workspaceRoot: string): PlanNudge {
  const nudged = new Set<string>()
  return {
    reset: () => nudged.clear(),
    stage: (call, next) =>
      next(call).then(async (result) => {
        // A failed call is its own feedback; and the hint is about what to do
        // BEFORE changing files, so a read-only call has nothing to say here.
        if (result.isError || !MUTATING_FILE_TOOLS.has(call.name)) return result
        const key = call.ctx.sessionId ?? 'current'
        if (nudged.has(key)) return result
        const plan = await readPlan(workspaceRoot, call.ctx.sessionId)
        if (plan?.status === 'active') return result
        nudged.add(key)
        return appendHint(result)
      }),
  }
}

/**
 * Add the hint as a SEPARATE block, never by editing the tool's own output.
 *
 * Most tools answer with a JSON envelope inside their first text block. Appending
 * a sentence to it would turn valid JSON into invalid JSON for every consumer
 * that parses the result — a real break, caused by an advisory line. A second
 * block is visible to the model and invisible to anything reading `content[0]`.
 */
function appendHint(result: CallToolResult): CallToolResult {
  return { ...result, content: [...result.content, { type: 'text', text: NO_PLAN_HINT }] }
}
