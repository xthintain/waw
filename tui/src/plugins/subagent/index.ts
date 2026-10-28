/**
 * The subagent mechanism, as a plugin.
 *
 * It owns the `cmd::subagent` contract and the bookkeeping around dispatching
 * work (batching, concurrency, background records), and asks the host for the
 * one thing it cannot build itself: an isolated child run. That split is the
 * point — a mechanism decides WHEN to fan out and WHAT to return; the kernel
 * decides what "isolated" means.
 *
 * Switched off in `/modules`, the tool stops being offered and background
 * records already in flight keep running (their abort controllers are not tied
 * to the module switch — the work was already dispatched, and killing it on a
 * menu toggle would be a surprise). Unloading the plugin takes the tool and the
 * module with it.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { SUBAGENT_TOOL_NAME, subagentDefinition, subagentHandler } from './tool.js'

export const subagentPlugin: BundledPlugin = {
  name: 'subagent',
  summary: '隔离子 agent 派发（cmd::subagent）：并发、后台运行、独立历史',
  factory(api, host) {
    api.modules.declare({
      id: 'subagent',
      summary:
        '派发隔离子 agent（cmd::subagent）。关掉只是不再向模型提供该工具；已派发的后台任务仍会跑完，可用 runId 查询。',
      owns: { tools: [SUBAGENT_TOOL_NAME] },
    })
    const registered = host.tools.register(subagentDefinition(), subagentHandler(host.nested))
    if (!registered.ok) {
      throw new Error(`cmd::subagent could not be registered: ${registered.reason ?? 'unknown'}`)
    }
    return () => {
      host.tools.unregister(SUBAGENT_TOOL_NAME)
    }
  },
}
