// In-process scheduler for desktop/TUI: timers that start (or enqueue into) a
// conversation run while the host process is alive.
//
// Web-agent's scheduler is backed by the gateway DB + wake queue and fires even
// when no client is connected. The TUI host has no gateway, so this is
// deliberately process-local: jobs live in memory, fire only while the host is
// running, and target the session that created them. The tool layer reports
// that limitation instead of pretending otherwise.

export type SchedulerJobStatus = 'scheduled' | 'fired' | 'cancelled'

export interface SchedulerJob {
  id: string
  task: string
  /** Epoch ms. */
  runAt: number
  intervalMs?: number
  /** The conversation that receives the wake-up. */
  sessionId?: string
  status: SchedulerJobStatus
  createdAt: number
  firedAt?: number
  lastError?: string
  /** Why the last firing was skipped (e.g. the session was not active). */
  note?: string
}

export type SchedulerDispatcher = (task: string, job: SchedulerJob) => void

const MAX_TIMEOUT = 2 ** 31 - 1

export class Scheduler {
  private readonly jobs = new Map<string, SchedulerJob>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private dispatcher: SchedulerDispatcher | null = null

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * The feed installs this after it owns the run slot. Without it, due jobs are
   * recorded as fired but go nowhere — which the job's `lastError` reports.
   */
  setDispatcher(dispatcher: SchedulerDispatcher | null): void {
    this.dispatcher = dispatcher
  }

  schedule(input: {
    id?: string
    task: string
    runAt?: number
    delayMs?: number
    intervalMs?: number
    sessionId?: string
  }): SchedulerJob {
    const now = this.now()
    const runAt =
      typeof input.delayMs === 'number' && input.delayMs > 0
        ? now + input.delayMs
        : (input.runAt ?? NaN)
    if (!Number.isFinite(runAt)) throw new Error('runAt/delayMs required')
    if (!input.task.trim()) throw new Error('task required')
    if (input.intervalMs != null && input.intervalMs <= 0) {
      throw new Error('intervalMs must be > 0')
    }
    const id = (input.id ?? `job-${Math.random().toString(36).slice(2, 10)}`).trim()
    if (!id) throw new Error('id must not be empty')
    // Re-scheduling the same id replaces the old job, like web's registry.
    this.cancelExisting(id)
    const job: SchedulerJob = {
      id,
      task: input.task,
      runAt,
      ...(input.intervalMs ? { intervalMs: input.intervalMs } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      status: 'scheduled',
      createdAt: now,
    }
    this.jobs.set(id, job)
    this.arm(job)
    return job
  }

  cancel(id: string): boolean {
    const had = this.jobs.has(id)
    this.cancelExisting(id)
    return had
  }

  list(): SchedulerJob[] {
    return [...this.jobs.values()].sort((a, b) => a.runAt - b.runAt)
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private cancelExisting(id: string): void {
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.jobs.delete(id)
  }

  private arm(job: SchedulerJob): void {
    const delay = Math.max(0, Math.min(MAX_TIMEOUT, job.runAt - this.now()))
    const timer = setTimeout(() => this.fire(job.id), delay)
    // A pending job must not be the only thing keeping the CLI process alive.
    timer.unref?.()
    this.timers.set(job.id, timer)
  }

  private fire(id: string): void {
    const job = this.jobs.get(id)
    if (!job || job.status === 'cancelled') return
    this.timers.delete(id)
    job.firedAt = this.now()
    if (!this.dispatcher) {
      job.status = 'fired'
      job.lastError = 'no dispatcher attached (host not ready or tool-only process)'
    } else {
      try {
        this.dispatcher(job.task, job)
        job.status = 'fired'
        delete job.lastError
      } catch (err) {
        job.status = 'fired'
        job.lastError = err instanceof Error ? err.message : String(err)
      }
    }
    if (job.intervalMs) {
      job.runAt = this.now() + job.intervalMs
      job.status = 'scheduled'
      this.arm(job)
    }
  }
}
