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
 * PERSISTENCE
 *
 * In the desktop host the schedule is a file (`<configDir>/scheduled-jobs.json`)
 * written on every change, so "明天 9 点跑一次" survives closing the app. A job
 * that came due while the host was down is re-armed with a catch-up and says so
 * on its row. The CLI is one process per invocation and has no conversation to
 * wake later, so it keeps the schedule in memory only and never touches the
 * desktop's file.
 *
 * WHAT UNLOADING AND SWITCHING OFF MEAN — AND WHAT THEY DO NOT
 *
 *   unloaded (host shutdown, test teardown) → timers are cleared and the pending
 *                                              save is flushed; jobs stay in the
 *                                              file for the next boot.
 *   module off (`/modules`)                  → `cmd::scheduler` is hidden from the
 *                                              model and from `/tools`, but the
 *                                              timers already armed keep running:
 *                                              a module switch hides a tool, it
 *                                              does not cancel time the user asked
 *                                              for. Jobs can still be cancelled
 *                                              with the tool before switching it
 *                                              off, or from the 任务 panel.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BundledPlugin } from '../../plugin/bundled.js'
import { Scheduler, type SchedulerJob } from '../../agent/scheduler.js'
import { SCHEDULER_TOOL_NAME, schedulerDefinition, schedulerHandler } from './tool.js'

const FILE_NAME = 'scheduled-jobs.json'
/** A burst of edits (create + rename) becomes one atomic write. */
const SAVE_DEBOUNCE_MS = 250

function readJobs(file: string): SchedulerJob[] {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { jobs?: unknown }
    return Array.isArray(raw.jobs) ? (raw.jobs as SchedulerJob[]) : []
  } catch {
    // Missing or corrupt: an empty schedule. Losing the file costs the jobs, not
    // the host — the alternative (throwing at boot) costs everything.
    return []
  }
}

function writeJobs(file: string, jobs: readonly SchedulerJob[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    // Write-then-rename: a crash mid-write leaves the previous file intact.
    const tmp = `${file}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ version: 1, jobs }, null, 2)}\n`)
    renameSync(tmp, file)
  } catch {
    // A read-only config dir must not take the tool down; the in-memory
    // schedule keeps working for this process.
  }
}

export const schedulerPlugin: BundledPlugin = {
  name: 'scheduler',
  summary: '定时任务：到点唤醒创建任务的会话（cmd::scheduler），桌面端落盘、重启后补跑',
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

    const file = join(host.paths.configDir, FILE_NAME)
    /** The CLI has no later run to wake; keeping its file would clobber desktop's. */
    const persistent = host.mode === 'desktop'
    let saveTimer: ReturnType<typeof setTimeout> | null = null

    const flush = (): void => {
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      if (persistent) writeJobs(file, jobs.list())
    }

    const unsubscribeSave = jobs.subscribe(() => {
      if (!persistent || saveTimer) return
      saveTimer = setTimeout(() => {
        saveTimer = null
        writeJobs(file, jobs.list())
      }, SAVE_DEBOUNCE_MS)
      saveTimer.unref?.()
    })

    if (persistent) jobs.restore(readJobs(file))

    // The module's `api` IS the scheduler, so a consumer (and a test) asks the
    // registry for it instead of importing the composition's field. The module's
    // dispose stops the timers; the registry calls it on unload.
    const declared = api.modules.declare({
      id: 'scheduler',
      summary:
        '定时任务与唤醒（cmd::scheduler）。桌面端落盘，重启后未到期的任务继续计时、错过的补跑一次；关掉只是不再向模型提供该工具。',
      owns: { tools: [SCHEDULER_TOOL_NAME] },
      api: jobs,
      dispose: () => {
        unsubscribeSave()
        // Flush before dispose: the host is going down and the last change must
        // reach the file, not the timer that was about to write it.
        flush()
        jobs.dispose()
      },
    })
    if (!declared.ok) {
      unsubscribeSave()
      jobs.dispose()
      throw new Error(`scheduler module not declared: ${declared.reason ?? 'unknown reason'}`)
    }

    const registered = host.tools.register(schedulerDefinition(), schedulerHandler(jobs))
    if (!registered.ok) {
      unsubscribeSave()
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
