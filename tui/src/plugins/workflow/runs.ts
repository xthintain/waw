/**
 * In-process run registry: the TUI's stand-in for the web agent's run worker.
 *
 * A run is started by a tool call but does NOT belong to it — the tool returns a
 * `queued` summary immediately and the graph keeps executing while the
 * conversation moves on. That is the whole reason this module owns its own
 * AbortController per run instead of borrowing the calling turn's signal.
 *
 * What the web gets from a child process and this cannot: process isolation. What
 * it gets from the database and this cannot: runs that survive a restart. Both are
 * stated in `execute-graph.ts` / the plan rather than quietly assumed; Phase E
 * wires the panel to `list`/`get` and persistence can land there.
 */
import { randomUUID } from 'node:crypto'
import type { BundledNested, CallToolResult } from '../../plugin/bundled.js'
import { executeWorkflowGraph } from './execute-graph.js'
import { createInitialProgress, type NodeProgress, type ProgressSnapshot } from './progress.js'
import { mergeResources, type WorkflowPrompt, type WorkflowResources } from './types.js'
import { validateWorkflowPrompt } from './validate.js'

export type WorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface WorkflowRunSummary {
  id: string
  sessionId: string
  /** The template this run was submitted from, when it was. */
  templateId?: string
  status: WorkflowRunStatus
  /**
   * The web reports the sandbox mode it managed to create. This program has no
   * sandbox, and saying `'in-process'` is more useful than claiming one.
   */
  sandboxMode: 'in-process'
  createdAt: string
  endedAt?: string
  error?: string
  /** Values from `Output` nodes, keyed by their `key`. */
  outputs?: Record<string, unknown>
  nodes?: NodeProgress[]
  currentNodeId?: string
  progress?: { done: number; total: number }
}

export interface StartRunInput {
  sessionId: string
  prompt: WorkflowPrompt
  templateId?: string
  resources?: WorkflowResources
}

export interface WorkflowRunDeps {
  /** One isolated child turn (Agent nodes). */
  nested: BundledNested
  /** One tool call through the kernel executor (Tool nodes). */
  callTool: (
    name: string,
    args: Record<string, unknown>,
    opts: { signal: AbortSignal; sessionId: string; runId: string },
  ) => Promise<CallToolResult>
  /** Status changes, as the web runtime emits them. */
  emitStatus: (run: WorkflowRunSummary) => void
}

export class WorkflowRuns {
  private readonly runs = new Map<string, WorkflowRunSummary>()
  private readonly live = new Map<string, AbortController>()

  constructor(private readonly deps: WorkflowRunDeps) {}

  /**
   * Validate, record `queued`, and start executing in the background.
   *
   * Throws on an invalid graph — the caller (the `workflow::run` tool) turns that
   * into a tool error, which is the only place the caller can still fix it.
   */
  start(input: StartRunInput): WorkflowRunSummary {
    const validated = validateWorkflowPrompt(input.prompt)
    if (!validated.ok || !validated.order) {
      throw new Error(validated.errors?.join('; ') ?? 'invalid prompt')
    }

    const resources = mergeResources(input.resources)
    const id = randomUUID()
    const summary: WorkflowRunSummary = {
      id,
      sessionId: input.sessionId,
      ...(input.templateId ? { templateId: input.templateId } : {}),
      status: 'queued',
      sandboxMode: 'in-process',
      createdAt: new Date().toISOString(),
      nodes: createInitialProgress(validated.order, input.prompt),
      progress: { done: 0, total: validated.order.length },
    }
    this.runs.set(id, summary)
    // Captured BEFORE execution starts: the executor runs synchronously up to
    // its first await, so by the end of this method the stored summary may
    // already say `running`. The caller's summary must describe what it
    // submitted, not race the run it just started.
    const submitted: WorkflowRunSummary = { ...summary }

    const abort = new AbortController()
    this.live.set(id, abort)
    this.emit(id)

    // A timeout is an AbortSignal like any other, so the executor reports it as
    // `cancelled`. Remembering that we were the ones to abort lets the run end as
    // `failed` with a reason the user can act on, instead of looking like a stop.
    let timedOut = false
    const timer =
      resources.timeoutSec > 0
        ? setTimeout(() => {
            timedOut = true
            abort.abort(new Error('timeout'))
          }, resources.timeoutSec * 1000)
        : undefined

    void executeWorkflowGraph({
      runId: id,
      sessionId: input.sessionId,
      prompt: input.prompt,
      order: validated.order,
      maxConcurrent: resources.maxConcurrent,
      network: resources.network,
      signal: abort.signal,
      nested: this.deps.nested,
      callTool: (name, args, signal) =>
        this.deps.callTool(name, args, { signal, sessionId: input.sessionId, runId: id }),
      onProgress: (snapshot) => this.recordProgress(id, snapshot),
    })
      .then((result) => {
        if (timedOut && result.status === 'cancelled') {
          this.finish(id, {
            status: 'failed',
            error: `run timed out after ${resources.timeoutSec}s`,
          })
          return
        }
        this.finish(id, result)
      })
      .catch((err: unknown) => {
        this.finish(id, {
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        })
      })
      .finally(() => {
        if (timer) clearTimeout(timer)
        this.live.delete(id)
      })

    return submitted
  }

  /** Stop a live run. False when it was never live (or already finished). */
  cancel(runId: string): boolean {
    const abort = this.live.get(runId)
    if (!abort) return false
    abort.abort(new Error('cancelled'))
    return true
  }

  get(runId: string): WorkflowRunSummary | undefined {
    return this.runs.get(runId)
  }

  /** Newest first; optionally only one conversation's. */
  list(sessionId?: string): WorkflowRunSummary[] {
    const all = [...this.runs.values()]
    const filtered = sessionId ? all.filter((r) => r.sessionId === sessionId) : all
    return filtered.reverse()
  }

  private recordProgress(runId: string, snapshot: ProgressSnapshot): void {
    const run = this.runs.get(runId)
    if (!run) return
    const wasQueued = run.status === 'queued'
    run.nodes = snapshot.nodes
    run.progress = snapshot.progress
    if (snapshot.currentNodeId !== undefined) run.currentNodeId = snapshot.currentNodeId
    else delete run.currentNodeId
    if (wasQueued) run.status = 'running'
    // Node-level progress is not an event the contract carries (web polls
    // `getRun` for it); only the queued → running edge is worth emitting.
    if (wasQueued) this.emit(runId)
  }

  private finish(
    runId: string,
    result: {
      status: 'completed' | 'failed' | 'cancelled'
      outputs?: Record<string, unknown>
      error?: string
    },
  ): void {
    const run = this.runs.get(runId)
    if (!run) return
    run.status = result.status
    run.endedAt = new Date().toISOString()
    if (result.outputs) run.outputs = result.outputs
    if (result.error) run.error = result.error
    this.emit(runId)
  }

  private emit(runId: string): void {
    const run = this.runs.get(runId)
    if (run) this.deps.emitStatus(run)
  }
}
