/**
 * Background tasks, as a bundled plugin.
 *
 * The registry itself lives on the host (the composition owns it, because the
 * host must kill its jobs on shutdown). This plugin is the part that belongs to
 * a mechanism: the model's tool, the module switch, and the two wires the
 * registry cannot own — the wake port and the event stream.
 *
 * WHAT THE SWITCH MEANS
 *
 *   off (`/modules`)      → `cmd::task` is hidden from the model and `/tools`.
 *                           Jobs already running keep running and still wake
 *                           their conversation: a module switch hides a tool, it
 *                           does not cancel work the user asked for.
 *   unloaded (shutdown)   → the host kills every live job; nothing is left in a
 *                           process group of its own.
 *
 * In a CLI host there is no task registry at all — one process per invocation
 * has no conversation to wake — so this plugin installs nothing. It does not
 * throw: an expected absence must not paint a "failed" line on every CLI boot.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { TASK_TOOL_NAME, taskDefinition, taskHandler } from './tool.js'

export const tasksPlugin: BundledPlugin = {
  name: 'tasks',
  summary: '后台任务（cmd::task）：超预算的 shell 调用转入后台，结束后唤醒会话',
  factory(api, host) {
    const tasks = host.tasks
    if (!tasks) return () => {}

    // The completion notice goes through the HOST's run slot, exactly like a
    // scheduler wake: the feed owns conversations, and a mechanism that reached
    // into them would be the coupling the plugin boundary exists to prevent.
    tasks.setHooks({ wake: (text, opts) => host.wake(text, opts) })
    // Every state change becomes an event, so a client renders the strip and the
    // panel from the stream rather than polling /tasks.
    const unsubscribe = tasks.subscribe((task) => {
      // Workflow-owned tasks stay inside their run; surfacing them here would
      // put a detached build from a parallel design unit into the main strip.
      if (task.origin?.kind === 'workflow') return
      host.emit({ type: 'task_updated', task }, task.sessionId)
    })

    const declared = api.modules.declare({
      id: 'tasks',
      summary:
        '后台任务：超出前台预算的 shell 调用转入后台，cmd::task 查看/等待/终止。关掉只是隐藏该工具；已在跑的任务继续运行并在结束时唤醒会话。',
      owns: { tools: [TASK_TOOL_NAME] },
      api: tasks,
      // Unloading is not cancellation: the host kills the jobs on shutdown, and
      // a module switch must leave them alone (a task can outlive the panel that
      // hides it). Only this plugin's own subscriptions are taken back here.
      dispose: () => unsubscribe(),
    })
    if (!declared.ok) {
      unsubscribe()
      throw new Error(`tasks module not declared: ${declared.reason ?? 'unknown reason'}`)
    }

    const registered = host.tools.register(
      taskDefinition(),
      taskHandler(tasks, (name, args, opts) => host.tools.call(name, args, opts)),
    )
    if (!registered.ok) {
      unsubscribe()
      throw new Error(`cmd::task not registered: ${registered.reason ?? 'unknown reason'}`)
    }

    return () => {
      host.tools.unregister(TASK_TOOL_NAME)
    }
  },
}
