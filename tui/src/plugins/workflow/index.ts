/**
 * Workflow: the ComfyUI-shaped graph engine, as a plugin.
 *
 * WHY IT IS A PLUGIN
 *
 * The web runtime keeps this in `workflow/` — graph, node kinds, a per-run worker
 * — and a user can live without it. Everything it owns here is a tool family and
 * a registry of runs; nothing in the kernel knows a graph exists. With the module
 * off, `workflow::*` disappears and the conversation is unchanged.
 *
 * WHAT THE WEB'S PER-RUN WORKER BECOMES
 *
 * Each run gets its own AbortController and executes in the background, bounded by
 * `timeoutSec` and `maxConcurrent`. Process isolation and cgroup limits are not
 * reproduced — this is one user's program, and a run that blocks the loop blocks
 * the program. That trade is stated in `execute-graph.ts` rather than implied.
 *
 * WHERE THE GRAPH STATE LIVES
 *
 * Templates are files under `<configDir>/workflows/`, so they survive a restart
 * and can be edited by hand. RUNS are in memory only: a restart forgets them.
 * Persisting runs belongs with the panel that reads them (Phase E), together with
 * the event stream that reports them.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { WorkflowRuns } from './runs.js'
import { WorkflowTemplateStore } from './templates.js'
import { registerWorkflowTools, unregisterWorkflowTools, WORKFLOW_TOOL_NAMES } from './tools.js'

const WORKFLOW_MODULE_ID = 'workflow'

export const workflowPlugin: BundledPlugin = {
  name: WORKFLOW_MODULE_ID,
  summary: '工作流图引擎（ComfyUI 风格节点）+ 模板 + 进程内 Run（workflow::*）',
  factory(api, host) {
    const bindings = new Map<string, string>()
    const templates = new WorkflowTemplateStore(host.paths.configDir)
    const runs = new WorkflowRuns({
      nested: host.nested,
      getTemplate: (id) => templates.get(id),
      callTool: (name, args, opts) =>
        host.tools.call(name, args, {
          signal: opts.signal,
          sessionId: opts.sessionId,
          requestId: `workflow:${opts.runId}`,
        }),
      // The contract's shape, exactly: a run id and a status. Progress lives on
      // the summary and is read through the module api.
      emitStatus: (run) =>
        host.emit(
          { type: 'workflow_run_updated', runId: run.id, status: run.status },
          run.sessionId,
        ),
      // `notify: 'wake'` on a run ends here: the feed decides whether this starts
      // a turn or joins the conversation's queue (busy = queue, never overwrite).
      wake: (task, sessionId) => host.wake(task, { sessionId }),
    })

    api.modules.declare({
      id: WORKFLOW_MODULE_ID,
      summary:
        '工作流图引擎：ComfyUI 风格节点图（13 种节点）+ 模板文件 + 进程内 Run。关掉则不向模型提供 workflow::* 工具；已存模板保留，正在跑的 Run 会被取消。',
      owns: { tools: [...WORKFLOW_TOOL_NAMES] },
      // Phase E's workflow page reads runs and templates from here.
      api: { templates, runs, bindings },
    })

    // Both modes: nothing here needs a GUI. The engine is in-process and the tool
    // calls go through the same `nested` / `tools.call` seams the CLI already has.
    registerWorkflowTools({ host, templates, runs, bindings })

    return () => {
      for (const run of runs.list()) runs.cancel(run.id)
      unregisterWorkflowTools(host)
    }
  },
}
