/**
 * Hooks: the automatic checks that run after a tool changed a file.
 *
 * WHY IT IS A PLUGIN
 *
 * It used to be two calls hard-wired into `ToolExecutor.route` — so the program
 * could not run without it, `/modules` could not show it, and a user could not
 * turn off a check that was injecting text into every tool result the model
 * read. The executor's `toolCall` pipeline is exactly the seam for this: the
 * stage sees the call, lets the rest of the chain run, then post-processes the
 * result — the same shape the inline code had.
 *
 * THE SWITCH
 *
 * The stage stays installed and asks `isEnabled('hooks')` PER CALL. Removing a
 * stage on disable would need a re-insert path for switching back on, and the
 * module's own `owns.pipelines` already says who it belongs to.
 *
 * WHAT RUNS
 *
 * `SyntaxGuard` (a parse of the written code file) and `LineCountGuard` (the
 * project's line ceiling). Both report to the UI; only a failing check injects a
 * `=== hook:<id> ===` block into the tool result the model reads.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { CallToolResult } from '../../agent/types.js'
import type { ChainStage } from '../../plugin/module-handle.js'
import type { ToolCall } from '../../agent/tool-executor.js'
import { applyHookReports, runCodeGuardHooks } from './engine.js'

const HOOKS_MODULE_ID = 'hooks'

/** Post-process one tool result. Exported for the runner test. */
export const hooksStage: ChainStage<ToolCall, Promise<CallToolResult>> = (call, next) =>
  next(call).then(async (result) => {
    // A failed call gets no report: the model already has the failure.
    if (result.isError) return result
    const reports = await runCodeGuardHooks(call.name, call.args, call.ctx)
    return applyHookReports(result, reports)
  })

export const hooksPlugin: BundledPlugin = {
  name: HOOKS_MODULE_ID,
  summary: '代码写入后的自动检查（语法 / 行数），结果回注工具返回',
  factory(api) {
    api.modules.declare({
      id: HOOKS_MODULE_ID,
      summary:
        'Hooks：工具写入代码文件后跑 SyntaxGuard（语法）与 LineCountGuard（行数），UI 显示报告，出错才回注模型上下文。关掉则不跑任何 hook。',
      owns: { pipelines: [HOOKS_MODULE_ID] },
    })
    const inserted = api.modules.insertStage('toolCall', {
      id: HOOKS_MODULE_ID,
      stage: (call: ToolCall, next) => {
        if (!api.modules.isEnabled(HOOKS_MODULE_ID)) return next(call)
        return hooksStage(call, next)
      },
    })
    if (!inserted.ok) {
      throw new Error(`hooks stage could not be installed: ${inserted.reason ?? 'unknown'}`)
    }
    // The stage is taken back by the loader (`removeAllFor`); nothing else to do.
  },
}
