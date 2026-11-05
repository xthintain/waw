// Scheduler for desktop/TUI: timers that start (or enqueue into) a conversation
// run, persisted so a scheduled task outlives the host process.
//
// Web-agent's scheduler is backed by the gateway DB + wake queue and fires even
// when no client is connected. The TUI host has no gateway, so this stays a
// local mechanism: jobs live in a JSON file under the config dir, the desktop
// host restores them at boot, and a job that came due while the host was down
// is run once shortly after boot (labeled as a catch-up, never silently).
//
// The core is deliberately clock-injectable and free of I/O: persistence is the
// plugin's job (see plugins/scheduler), so unit tests never touch the disk.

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
  cancelledAt?: number
  /** How many times this job has fired (interval jobs count each round). */
  fireCount?: number
  lastError?: string
  /** Why the last firing was skipped (e.g. the session was not active). */
  note?: string
  /** Re-armed from the persisted file after a host restart. */
  restored?: boolean
}

export type SchedulerDispatcher = (task: string, job: SchedulerJob) => void

export type SchedulerListener = (jobs: readonly SchedulerJob[]) => void

/** How long a job that came due while the host was down waits after boot. */
const CATCH_UP_GRACE_MS = 1_500

/** Terminal rows kept for the panel; the file is rewritten on every change. */
const HISTORY_LIMIT = 30

const MAX_TIMEOUT = 2 ** 31 - 1

function isFiniteTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export class Scheduler {
  private readonly jobs = new Map<string, SchedulerJob>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly listeners = new Set<SchedulerListener>()
  private dispatcher: SchedulerDispatcher | null = null

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * The feed installs this after it owns the run slot. Without it, due jobs are
   * recorded as fired but go nowhere — which the job's `lastError` reports.
   */
  setDispatcher(dispatcher: SchedulerDispatcher | null): void {
    this.dispatcher = dispatcher
  }

  /** Called on every mutation, with the same shape `list()` returns. */
  subscribe(listener: SchedulerListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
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
    this.changed()
    return job
  }

  /**
   * Mark a pending job cancelled and keep it as history.
   *
   * True only when there was something to cancel: a fired one-shot or an
   * already-cancelled job must not look like a fresh cancellation.
   */
  cancel(id: string): boolean {
    const job = this.jobs.get(id)
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    if (!job) return false
    if (job.status !== 'scheduled') return false
    job.status = 'cancelled'
    job.cancelledAt = this.now()
    this.prune()
    this.changed()
    return true
  }

  list(): SchedulerJob[] {
    const rank = (job: SchedulerJob): number => (job.status === 'scheduled' ? 0 : 1)
    return [...this.jobs.values()].sort((a, b) => {
      const byRank = rank(a) - rank(b)
      if (byRank !== 0) return byRank
      if (a.status === 'scheduled') return a.runAt - b.runAt
      return (b.firedAt ?? b.cancelledAt ?? b.runAt) - (a.firedAt ?? a.cancelledAt ?? a.runAt)
    })
  }

  /**
   * Adopt jobs read from the persisted file.
   *
   * - pending jobs are re-armed;
   * - a one-shot that came due while the host was down runs once after a short
   *   grace period (the feed installs its run slot after plugins load);
   * - interval jobs jump to their next occurrence instead of firing in a burst;
   * - terminal rows are kept as history, so the panel does not look like the
   *   schedule never existed.
   */
  restore(input: readonly SchedulerJob[]): number {
    const now = this.now()
    let adopted = 0
    for (const raw of input) {
      if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) continue
      if (typeof raw.task !== 'string' || !raw.task.trim()) continue
      if (!isFiniteTime(raw.runAt)) continue
      const job: SchedulerJob = {
        ...raw,
        id: raw.id.trim(),
        status: raw.status === 'cancelled' ? 'cancelled' : raw.status,
        restored: true,
      }
      // Replace whatever this process held under the same id: the file is the
      // truth at boot, and a duplicate id would leak a stale timer.
      this.cancelExisting(job.id)
      this.jobs.set(job.id, job)
      adopted += 1
      if (job.status !== 'scheduled') continue
      if (job.intervalMs && job.intervalMs > 0) {
        job.runAt = nextOccurrence(job.runAt, job.intervalMs, now)
        this.arm(job)
        continue
      }
      if (job.runAt <= now) {
        job.note = '宿主重启后补跑'
        this.arm(job, CATCH_UP_GRACE_MS)
        continue
      }
      this.arm(job)
    }
    this.prune()
    this.changed()
    return adopted
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.listeners.clear()
  }

  private changed(): void {
    if (this.listeners.size === 0) return
    const snapshot = this.list()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // A listener is a report, not a reason to lose the timer.
      }
    }
  }

  /** Terminal rows past the limit are dropped oldest-first. */
  private prune(): void {
    const terminal = [...this.jobs.values()].filter((job) => job.status !== 'scheduled')
    if (terminal.length <= HISTORY_LIMIT) return
    terminal
      .sort((a, b) => (a.firedAt ?? a.cancelledAt ?? 0) - (b.firedAt ?? b.cancelledAt ?? 0))
      .slice(0, terminal.length - HISTORY_LIMIT)
      .forEach((job) => this.jobs.delete(job.id))
  }

  private cancelExisting(id: string): void {
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.jobs.delete(id)
  }

  private arm(job: SchedulerJob, extraDelayMs = 0): void {
    // A job already due still waits out the caller's grace period: clamping the
    // runAt delta first keeps a catch-up from firing during plugin load.
    const untilDue = Math.max(0, job.runAt - this.now())
    const delay = Math.min(MAX_TIMEOUT, untilDue + extraDelayMs)
    const timer = setTimeout(() => this.fire(job.id), delay)
    // A pending job must not be the only thing keeping the CLI process alive.
    timer.unref?.()
    this.timers.set(job.id, timer)
  }

  private fire(id: string): void {
    const job = this.jobs.get(id)
    if (!job || job.status !== 'scheduled') return
    this.timers.delete(id)
    job.firedAt = this.now()
    job.fireCount = (job.fireCount ?? 0) + 1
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
      delete job.note
      this.arm(job)
    } else {
      this.prune()
    }
    this.changed()
  }
}

/** The first `base + n * interval` strictly after `now`. */
function nextOccurrence(base: number, intervalMs: number, now: number): number {
  if (base > now) return base
  const steps = Math.floor((now - base) / intervalMs) + 1
  return base + steps * intervalMs
}
