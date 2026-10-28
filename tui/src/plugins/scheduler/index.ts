/**
 * The scheduler, as a bundled plugin.
 *
 * WHY A PLUGIN AND NOT A FIELD ON THE COMPOSITION
 *
 * The timers are a mechanism, not a kernel primitive: nothing else in the program
 * needs to know they exist. While this was constructed inline, `/modules` could
 * not show it, a user could not switch it off, and the tool that drives it was
 * registered by whichever desktop tool file happened to be loaded — so "is the
 * scheduler part of this program?" had no single answer. As a plugin it declares
 * a module, owns its tool, and takes both back when unloaded.
 *
 * WHAT UNLOADING AND SWITCHING OFF MEAN — AND WHAT THEY DO NOT
 *
 *   unloaded (host shutdown, test teardown) → timers are cleared; jobs do not fire.
 *   module off (`/modules`)                  → `cmd::scheduler` is hidden from the
 *                                              model and from `/tools`, but the
 *                                              timers already armed keep running:
 *                                              a module switch hides a tool, it does
 *                                              not cancel time the user asked for.
 *                                              Jobs can still be cancelled with the
 *                                              tool before switching it off.
 * The summary line says the first two so a user reading `/modules` is not misled.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import { Scheduler } from '../../agent/scheduler.js'
import { SCHEDULER_TOOL_NAME, schedulerDefinition, schedulerHandler } from './tool.js'

export const schedulerPlugin: BundledPlugin = {
  name: 'scheduler',
  summary: '进程内定时器：到点唤醒创建任务的会话（cmd::scheduler）',
  factory(api, host) {
    const jobs = new Scheduler()
    // The wake-up goes through the HOST's run slot, not through this plugin: the
    // feed owns the conversations, and a mechanism that reached into them would
    // be the coupling the plugin boundary exists to prevent. Before the feed is
    // built the host refuses with a reason, which the job then carries.
    jobs.setDispatcher((task, job) => {
      const woke = host.wake(task, job.sessionId ? { sessionId: job.sessionId } : undefined)
      if (!woke.ok) job.note = woke.reason ?? 'wake-up refused'
    })

    // The module's `api` IS the scheduler, so a consumer (and a test) asks the
    // registry for it instead of importing the composition's field. The module's
    // dispose stops the timers; the registry calls it on unload.
    const declared = api.modules.declare({
      id: 'scheduler',
      summary:
        '进程内定时器与唤醒（cmd::scheduler）。关掉只是不再向模型提供该工具；已登记的任务仍按其定时器触发。',
      owns: { tools: [SCHEDULER_TOOL_NAME] },
      api: jobs,
      dispose: () => jobs.dispose(),
    })
    if (!declared.ok) {
      jobs.dispose()
      throw new Error(`scheduler module not declared: ${declared.reason ?? 'unknown reason'}`)
    }

    const registered = host.tools.register(schedulerDefinition(), schedulerHandler(jobs))
    if (!registered.ok) {
      jobs.dispose()
      throw new Error(`cmd::scheduler not registered: ${registered.reason ?? 'unknown reason'}`)
    }

    return () => {
      // The runner already unregisters the tools this plugin registered; doing it
      // here too is idempotent and keeps a direct `factory()` call (a test that
      // does not go through the runner) honest.
      host.tools.unregister(SCHEDULER_TOOL_NAME)
    }
  },
}
