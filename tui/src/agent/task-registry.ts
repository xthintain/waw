/**
 * Background tasks: the process-local record of shell jobs that outlived their
 * tool call.
 *
 * A `shell::exec` that runs past its foreground budget is DETACHED, not killed —
 * the run moves on, and the command keeps going under a task. This registry is
 * what makes that honest: it names the task, tees its output to a log, records
 * how it ended, and hands the result back to the conversation through the wake
 * port.
 *
 * Process-local on purpose. The jobs are children of this process; when the host
 * exits they are killed by `dispose()`, and the next boot marks anything still
 * `running` as `lost` rather than pretending it survived.
 */
import { randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync, writeFileSync, type WriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import type {
  TuiTaskOrigin,
  TuiTaskOutput,
  TuiTaskStatus,
  TuiTaskSummary,
  TuiTaskWakeState,
} from '@waw/shared-types'
import { renameWithRetry } from '../local/atomic-rename.js'
import type { ShellJob } from './run-shell.js'
import { formatWakeText } from './task-notice.js'

// 任务行的形状唯一来源：`@waw/shared-types` 的 `tui-wire.ts`（desktop 壳同形）。
export type TaskStatus = TuiTaskStatus

/**
 * Where the completion notice went.
 *
 * `pending` covers the batching window (several tasks settling together produce
 * one wake), `skipped` is a wake the host refused — the session was not loaded,
 * or the model had already read the result.
 */
export type TaskWakeState = TuiTaskWakeState

export type TaskSummary = TuiTaskSummary

export type TaskOutput = TuiTaskOutput

export interface TaskWakeResult {
  ok: boolean
  reason?: string
}

export interface TaskRegistryHooks {
  /** The host's wake port: a message into the conversation, or the queue while it runs. */
  wake?: (text: string, opts: { sessionId: string }) => TaskWakeResult
}

export interface TaskRegistryOptions {
  /** Directory holding one json/out/err triple per task (usually `<configDir>/tasks`). */
  dir: string
  now?: () => number
  /** Settled tasks older than this are deleted (default 7 days). */
  retentionMs?: number
  /** Settled tasks kept per registry at most (default 200). */
  maxSettled?: number
  /** A task still running after this is killed (default 30 min, 0 disables). */
  maxRuntimeMs?: number
  /** Tail returned by `output()` when the caller names no budget. */
  defaultOutputBytes?: number
  /** Settles arriving inside this window wake the session once (default 750 ms). */
  wakeGraceMs?: number
  /** Cap on the bytes written to one task's log (default 8 MiB). */
  logCapBytes?: number
}

const DEFAULT_RETENTION_MS = 7 * 24 * 3600_000
const DEFAULT_MAX_SETTLED = 200
const DEFAULT_MAX_RUNTIME_MS = 30 * 60_000
const DEFAULT_OUTPUT_BYTES = 8_192
const DEFAULT_WAKE_GRACE_MS = 750
const DEFAULT_LOG_CAP_BYTES = 8 * 1024 * 1024
const PREVIEW_CHARS = 2_048
/** Output captured before the detach (the job's ring) is seeded into the log. */
const SEED_CHARS = 65_536

interface TaskStreams {
  out?: WriteStream
  err?: WriteStream
  bytes: number
}

export class TaskRegistry {
  private readonly dir: string
  private readonly now: () => number
  private readonly retentionMs: number
  private readonly maxSettled: number
  private readonly maxRuntimeMs: number
  private readonly defaultOutputBytes: number
  private readonly wakeGraceMs: number
  private readonly logCapBytes: number

  private readonly tasks = new Map<string, TaskSummary>()
  private readonly live = new Map<string, ShellJob>()
  private readonly streams = new Map<string, TaskStreams>()
  /**
   * Flush promises for closed logs.
   *
   * `output()` on a task that settled a millisecond ago must not read a file
   * that is still being drained: the caller is usually the model, reading once,
   * and an empty body is indistinguishable from "the command printed nothing".
   */
  private readonly flushed = new Map<string, Promise<unknown>>()
  private readonly killRequested = new Set<string>()
  private readonly maxTimers = new Map<string, NodeJS.Timeout>()
  private readonly wakeTimers = new Map<string, NodeJS.Timeout>()
  private readonly pendingWake = new Map<string, Set<string>>()
  private readonly listeners = new Set<(task: TaskSummary) => void>()

  private hooks: TaskRegistryHooks = {}
  private readyPromise: Promise<void> | null = null

  constructor(options: TaskRegistryOptions) {
    this.dir = options.dir
    this.now = options.now ?? Date.now
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS
    this.maxSettled = options.maxSettled ?? DEFAULT_MAX_SETTLED
    this.maxRuntimeMs = options.maxRuntimeMs ?? DEFAULT_MAX_RUNTIME_MS
    this.defaultOutputBytes = options.defaultOutputBytes ?? DEFAULT_OUTPUT_BYTES
    this.wakeGraceMs = options.wakeGraceMs ?? DEFAULT_WAKE_GRACE_MS
    this.logCapBytes = options.logCapBytes ?? DEFAULT_LOG_CAP_BYTES
  }

  setHooks(hooks: TaskRegistryHooks): void {
    this.hooks = { ...this.hooks, ...hooks }
  }

  /** Subscribe to state changes (the host turns these into `task_updated`). */
  subscribe(listener: (task: TaskSummary) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Load the previous run's records and mark anything still `running` as lost. */
  ready(): Promise<void> {
    this.readyPromise ??= this.load()
    return this.readyPromise
  }

  private async load(): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true })
      const names = await readdir(this.dir)
      for (const name of names) {
        if (!name.endsWith('.json')) continue
        const path = join(this.dir, name)
        let task: TaskSummary
        try {
          task = JSON.parse(await readFile(path, 'utf8')) as TaskSummary
        } catch {
          continue
        }
        if (!task?.id) continue
        if (task.status === 'running') {
          task.status = 'lost'
          task.error = 'host restarted before the task settled'
          task.wake = 'none'
          task.endedAt = new Date(this.now()).toISOString()
          await this.persist(task)
        }
        this.tasks.set(task.id, task)
      }
      await this.prune()
    } catch {
      // A task directory that cannot be read is not a reason to refuse to boot:
      // tasks are a convenience, the conversation is not.
    }
  }

  /**
   * Take ownership of a detached job.
   *
   * Called at the moment the process leaves the foreground, so the log can be
   * seeded with what it printed before the detach and then teed from there.
   */
  async adopt(input: {
    job: ShellJob
    command: string
    cwd: string
    sessionId?: string
    notify?: boolean
    origin?: TuiTaskOrigin
    foregroundMs?: number
  }): Promise<TaskSummary> {
    await this.ready()
    const { job } = input
    const at = this.now()
    const tail = job.tail(SEED_CHARS)
    const task: TaskSummary = {
      id: `task-${randomUUID().slice(0, 8)}`,
      kind: 'shell',
      sessionId: input.sessionId,
      ...(input.origin ? { origin: input.origin } : {}),
      command: input.command,
      cwd: input.cwd,
      pid: job.pid,
      status: 'running',
      startedAt: new Date(at).toISOString(),
      detachedAt: new Date(at).toISOString(),
      exitCode: null,
      timedOut: false,
      // A workflow-owned task is real work, but its completion belongs to the
      // run, never to the conversation that happens to share its session id.
      notify: input.notify !== false && input.origin?.kind !== 'workflow',
      wake: 'none',
      delivered: false,
      bytesOut: tail.totalOut,
      bytesErr: tail.totalErr,
      logTruncated: tail.truncated,
      tailPreview: preview(tail.stdout, tail.stderr),
    }
    this.tasks.set(task.id, task)
    this.live.set(task.id, job)

    const streams: TaskStreams = { bytes: 0 }
    const opened = this.openStreams(task.id)
    streams.out = opened.out
    streams.err = opened.err
    this.streams.set(task.id, streams)
    // The pre-detach output is part of the task's log; without the seed a task
    // would start with an empty log at the exact moment its command got busy.
    const seedNote = tail.truncated ? '… [earlier output truncated] …\n' : ''
    this.write(task.id, 'out', seedNote + tail.stdout)
    this.write(task.id, 'err', tail.stderr)

    job.onOutput((stream, chunk) => {
      this.write(task.id, stream, chunk.toString('utf8'))
      if (stream === 'out') task.bytesOut += chunk.byteLength
      else task.bytesErr += chunk.byteLength
    })

    if (this.maxRuntimeMs > 0) {
      const timer = setTimeout(() => {
        if (this.tasks.get(task.id)?.status !== 'running') return
        task.error = `max runtime exceeded (${Math.round(this.maxRuntimeMs / 1000)}s)`
        this.killRequested.add(task.id)
        job.kill('max-runtime')
      }, this.maxRuntimeMs)
      timer.unref?.()
      this.maxTimers.set(task.id, timer)
    }

    void job.done.then((result) => this.settle(task.id, result.exitCode, result.timedOut))
    this.emit(task)
    void this.persist(task)
    return task
  }

  /**
   * Task rows for one conversation.
   *
   * A main run never sees workflow-owned rows: those belong to the run's own
   * `cmd::task` scope. Passing the caller's `origin` narrows the view to that
   * run instead, so a workflow unit can still inspect its own detached shell.
   */
  list(
    sessionId?: string,
    opts: { origin?: TuiTaskOrigin; includeWorkflow?: boolean } = {},
  ): TaskSummary[] {
    const all = [...this.tasks.values()]
    const scoped = sessionId ? all.filter((t) => t.sessionId === sessionId) : all
    const rows = opts.origin
      ? scoped.filter((t) => t.origin?.runId === opts.origin!.runId)
      : opts.includeWorkflow
        ? scoped
        : scoped.filter((t) => t.origin?.kind !== 'workflow')
    return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  get(id: string): TaskSummary | undefined {
    return this.tasks.get(id)
  }

  /** Output tail: live from the job's ring, settled from the log files. */
  async output(id: string, maxBytes = this.defaultOutputBytes): Promise<TaskOutput | undefined> {
    const task = this.tasks.get(id)
    if (!task) return undefined
    const job = this.live.get(id)
    if (job) {
      const tail = job.tail(maxBytes)
      return {
        taskId: id,
        stdout: tail.stdout,
        stderr: tail.stderr,
        truncated: tail.truncated,
        bytesOut: task.bytesOut,
        bytesErr: task.bytesErr,
        logTruncated: task.logTruncated,
      }
    }
    await this.flushed.get(id)
    const [out, err] = await Promise.all([this.readLog(id, 'out'), this.readLog(id, 'err')])
    const stdout = tailChars(out, maxBytes)
    const stderr = tailChars(err, maxBytes)
    return {
      taskId: id,
      stdout: stdout.text,
      stderr: stderr.text,
      truncated: stdout.cut || stderr.cut,
      bytesOut: task.bytesOut,
      bytesErr: task.bytesErr,
      logTruncated: task.logTruncated,
    }
  }

  /** Kill a running task. A killed task never wakes the conversation. */
  kill(id: string): { ok: boolean; task?: TaskSummary; reason?: string } {
    const task = this.tasks.get(id)
    if (!task) return { ok: false, reason: 'unknown task' }
    if (task.status !== 'running') return { ok: false, task, reason: 'task already settled' }
    const job = this.live.get(id)
    if (!job) return { ok: false, task, reason: 'task is not running in this process' }
    this.killRequested.add(id)
    job.kill('task-kill')
    return { ok: true, task }
  }

  /** The model has seen the result — a later wake would only repeat it. */
  markDelivered(id: string): void {
    const task = this.tasks.get(id)
    if (!task || task.delivered) return
    task.delivered = true
    // Clear the pending wake here rather than at flush time: the task is read,
    // so a `pending` that survives would only be filtered once and then sit
    // there misrepresenting what happened.
    if (task.wake === 'pending') {
      task.wake = 'skipped'
      task.wakeReason = 'result read before the wake fired'
    }
    void this.persist(task)
  }

  /** Delete settled records past retention, and keep at most `maxSettled`. */
  async prune(): Promise<number> {
    const settled = [...this.tasks.values()]
      .filter((t) => t.status !== 'running')
      .sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt))
    const cutoff = this.now() - this.retentionMs
    const doomed = settled.filter((task, index) => {
      if (index >= this.maxSettled) return true
      const ended = Date.parse(task.endedAt ?? task.startedAt)
      return Number.isFinite(ended) && ended < cutoff
    })
    for (const task of doomed) {
      this.tasks.delete(task.id)
      await this.removeFiles(task.id)
    }
    return doomed.length
  }

  /** Kill every live job — the host is going away, and so are its children. */
  dispose(): void {
    for (const [id, job] of this.live) {
      this.killRequested.add(id)
      job.kill('shutdown')
      const task = this.tasks.get(id)
      if (task && task.status === 'running') {
        task.status = 'killed'
        task.error = 'host shutdown'
        task.wake = 'none'
        task.endedAt = new Date(this.now()).toISOString()
        task.durationMs = Date.parse(task.endedAt) - Date.parse(task.startedAt)
        this.writeSync(task)
      }
    }
    for (const timer of this.maxTimers.values()) clearTimeout(timer)
    for (const timer of this.wakeTimers.values()) clearTimeout(timer)
    for (const streams of this.streams.values()) {
      streams.out?.end()
      streams.err?.end()
    }
    this.maxTimers.clear()
    this.wakeTimers.clear()
    this.live.clear()
    this.streams.clear()
  }

  private settle(id: string, exitCode: number | null, timedOut: boolean): void {
    const task = this.tasks.get(id)
    if (!task || task.status !== 'running') return
    const killed = this.killRequested.has(id)
    task.status = killed ? 'killed' : exitCode === 0 ? 'done' : 'failed'
    task.exitCode = exitCode
    task.timedOut = timedOut && !killed
    task.endedAt = new Date(this.now()).toISOString()
    task.durationMs = Date.parse(task.endedAt) - Date.parse(task.startedAt)
    const job = this.live.get(id)
    if (job) {
      const tail = job.tail(SEED_CHARS)
      task.bytesOut = tail.totalOut
      task.bytesErr = tail.totalErr
      task.tailPreview = preview(tail.stdout, tail.stderr)
    }
    const timer = this.maxTimers.get(id)
    if (timer) clearTimeout(timer)
    this.maxTimers.delete(id)
    this.closeStreams(id)
    this.live.delete(id)
    this.emit(task)
    void this.persist(task)
    this.scheduleWake(task)
  }

  private scheduleWake(task: TaskSummary): void {
    if (
      !task.notify ||
      task.origin?.kind === 'workflow' ||
      task.status === 'killed' ||
      task.delivered
    ) {
      task.wake = 'none'
      void this.persist(task)
      return
    }
    const sessionId = task.sessionId
    if (!sessionId) {
      task.wake = 'skipped'
      task.wakeReason = 'task has no session'
      void this.persist(task)
      return
    }
    task.wake = 'pending'
    void this.persist(task)
    const pending = this.pendingWake.get(sessionId) ?? new Set<string>()
    pending.add(task.id)
    this.pendingWake.set(sessionId, pending)
    if (this.wakeTimers.has(sessionId)) return
    const timer = setTimeout(() => {
      this.wakeTimers.delete(sessionId)
      this.flushWake(sessionId)
    }, this.wakeGraceMs)
    timer.unref?.()
    this.wakeTimers.set(sessionId, timer)
  }

  private flushWake(sessionId: string): void {
    const ids = [...(this.pendingWake.get(sessionId) ?? [])]
    this.pendingWake.delete(sessionId)
    const ready = ids
      .map((id) => this.tasks.get(id))
      .filter((task): task is TaskSummary => !!task && task.wake === 'pending' && !task.delivered)
    if (ready.length === 0) return
    const wake = this.hooks.wake
    if (!wake) {
      for (const task of ready) {
        task.wake = 'skipped'
        task.wakeReason = 'no wake port'
        void this.persist(task)
        this.emit(task)
      }
      return
    }
    const result = wake(formatWakeText(ready), { sessionId })
    for (const task of ready) {
      task.wake = result.ok ? 'woken' : 'skipped'
      task.wakeReason = result.reason
      void this.persist(task)
      this.emit(task)
    }
  }

  /** End a task's logs and remember when their bytes have actually landed. */
  private closeStreams(id: string): void {
    const streams = this.streams.get(id)
    if (!streams) return
    this.streams.delete(id)
    const open = [streams.out, streams.err].filter((stream): stream is WriteStream => !!stream)
    const waits = open.map((stream) => finished(stream))
    for (const stream of open) stream.end()
    this.flushed.set(
      id,
      Promise.all(waits).catch(() => undefined),
    )
  }

  private emit(task: TaskSummary): void {
    for (const listener of this.listeners) listener({ ...task })
  }

  private openStreams(id: string): { out?: WriteStream; err?: WriteStream } {
    try {
      mkdirSync(this.dir, { recursive: true })
      return {
        out: createWriteStream(join(this.dir, `${id}.out`), { flags: 'a' }),
        err: createWriteStream(join(this.dir, `${id}.err`), { flags: 'a' }),
      }
    } catch {
      return {}
    }
  }

  private write(id: string, which: 'out' | 'err', text: string): void {
    if (!text) return
    const streams = this.streams.get(id)
    const stream = which === 'out' ? streams?.out : streams?.err
    if (!streams || !stream) return
    const task = this.tasks.get(id)
    const room = this.logCapBytes - streams.bytes
    if (room <= 0) {
      if (task) task.logTruncated = true
      return
    }
    const buf = Buffer.from(text, 'utf8')
    // Bytes, not characters: a cap counted in UTF-16 units silently doubles on
    // CJK output, and task logs contain a lot of it.
    const chunk = buf.byteLength <= room ? buf : buf.subarray(0, room)
    streams.bytes += chunk.byteLength
    if (chunk.byteLength < buf.byteLength && task) task.logTruncated = true
    stream.write(chunk)
  }

  private async readLog(id: string, which: 'out' | 'err'): Promise<string> {
    try {
      return await readFile(join(this.dir, `${id}.${which}`), 'utf8')
    } catch {
      return ''
    }
  }

  private async persist(task: TaskSummary): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true })
      const path = join(this.dir, `${task.id}.json`)
      const tmp = `${path}.tmp`
      await writeFile(tmp, JSON.stringify(task, null, 2), 'utf8')
      await renameWithRetry(tmp, path)
    } catch {
      // Best effort: an unwritable task dir must not break the conversation.
    }
  }

  /** Shutdown-path write: process exit leaves no time for an awaited rename. */
  private writeSync(task: TaskSummary): void {
    try {
      mkdirSync(this.dir, { recursive: true })
      const path = join(this.dir, `${task.id}.json`)
      writeFileSync(path, JSON.stringify(task, null, 2), 'utf8')
    } catch {
      /* best effort */
    }
  }

  private async removeFiles(id: string): Promise<void> {
    await Promise.all(
      ['json', 'out', 'err'].map((ext) =>
        rm(join(this.dir, `${id}.${ext}`), { force: true }).catch(() => undefined),
      ),
    )
  }
}

/** Last `cap` characters, with a marker telling the reader the head was cut. */
function tailChars(text: string, cap: number): { text: string; cut: boolean } {
  if (text.length <= cap) return { text, cut: false }
  return {
    text: `… [${text.length - cap} chars dropped] …\n` + text.slice(text.length - cap),
    cut: true,
  }
}

function preview(stdout: string, stderr: string): string {
  const joined = [stdout, stderr].filter(Boolean).join('\n')
  return joined.length <= PREVIEW_CHARS ? joined : joined.slice(joined.length - PREVIEW_CHARS)
}
