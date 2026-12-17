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
import {
  computeProgress,
  countSubProgress,
  createInitialProgress,
  settleRows,
  type NodeProgress,
  type ProgressBasis,
  type ProgressSnapshot,
  type SubProgressRow,
} from './progress.js'
import { applyFills, extractFillSlots } from './fill-slots.js'
import { mergeResources, type WorkflowPrompt, type WorkflowResources } from './types.js'
import { PREFLIGHT_AUDIT_TEMPLATE_ID } from './preflight-audit-template.js'
import type { WorkflowTemplate } from './templates.js'
import { validateWorkflowPrompt } from './validate.js'

export type WorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface WorkflowRunSummary {
  id: string
  sessionId: string
  /** The template this run was submitted from, when it was. */
  templateId?: string
  /** Human-facing topic (explore) — used by the task panel and the wake message. */
  label?: string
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
  /** Internal rows reported by a node such as AgentDag. */
  subProgress?: SubProgressRow[]
  /** Whether `progress` counts graph nodes or sub-progress rows. */
  progressBasis?: ProgressBasis
  currentNodeId?: string
  progress?: { done: number; total: number }
  /** `notify: 'wake'` was honoured (the task may have been queued, not started). */
  notified?: boolean
  /** Why the wake-up did not happen; the run itself still finished. */
  wakeError?: string
}

export interface StartRunInput {
  sessionId: string
  prompt: WorkflowPrompt
  templateId?: string
  /** Topic shown in the task panel and in the wake message. */
  label?: string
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
  /** Template lookup for `startFromTemplate` (wired by the workflow plugin). */
  getTemplate?: (id: string) => Promise<WorkflowTemplate | null>
  /**
   * Put a finished run's report in front of the model. The feed owns the run
   * slot: a busy conversation queues the text, an idle one starts a turn.
   */
  wake?: (task: string, sessionId: string) => { ok: boolean; reason?: string }
}

export class WorkflowRuns {
  private readonly runs = new Map<string, WorkflowRunSummary>()
  private readonly live = new Map<string, AbortController>()
  /**
   * One deferred per run, resolved in `finish` (completed, failed or cancelled).
   *
   * A tool that must block on its own run (`cmd::design::verify`) cannot poll:
   * the tool call holds the conversation's turn, and a poll loop is just a
   * slower notification. Runs stay in-memory, so the promise never needs to
   * outlive this process.
   */
  private readonly settled = new Map<
    string,
    { promise: Promise<WorkflowRunSummary>; resolve: (run: WorkflowRunSummary) => void }
  >()
  /** Per-run observers (design-tree maps sub-progress without polling). */
  private readonly observers = new Map<string, Set<(run: WorkflowRunSummary) => void>>()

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
    const notify = resources.notify
    const id = randomUUID()
    const summary: WorkflowRunSummary = {
      id,
      sessionId: input.sessionId,
      ...(input.templateId ? { templateId: input.templateId } : {}),
      ...(input.label ? { label: input.label } : {}),
      status: 'queued',
      sandboxMode: 'in-process',
      createdAt: new Date().toISOString(),
      nodes: createInitialProgress(validated.order, input.prompt),
      progress: { done: 0, total: validated.order.length },
    }
    this.runs.set(id, summary)
    let resolveSettled: (run: WorkflowRunSummary) => void = () => {}
    const promise = new Promise<WorkflowRunSummary>((resolve) => {
      resolveSettled = resolve
    })
    this.settled.set(id, { promise, resolve: resolveSettled })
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
          this.finish(
            id,
            {
              status: 'failed',
              error: `run timed out after ${resources.timeoutSec}s`,
              settleReason: '运行超时，已中止',
            },
            notify,
          )
          return
        }
        this.finish(id, result, notify)
      })
      .catch((err: unknown) => {
        this.finish(
          id,
          {
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
          },
          notify,
        )
      })
      .finally(() => {
        if (timer) clearTimeout(timer)
        this.live.delete(id)
      })

    return submitted
  }

  /**
   * Start a run from a stored/built-in template, filling its input nodes.
   *
   * This is the only path that may start a `trigger` template. Unknown fill
   * keys are refused for triggered templates: silently ignoring a typo would
   * run an empty spec and turn a configuration mistake into N model calls.
   */
  async startFromTemplate(
    templateId: string,
    input: Omit<StartRunInput, 'prompt' | 'templateId'> & {
      fills?: Record<string, unknown>
    },
  ): Promise<WorkflowRunSummary> {
    const template = await this.deps.getTemplate?.(templateId)
    if (!template) throw new Error(`workflow template not found: ${templateId}`)
    const fills = input.fills ?? {}
    if (template.trigger) {
      const slots = new Set(extractFillSlots(template.prompt).map((slot) => slot.key))
      const unknown = Object.keys(fills).filter((key) => !slots.has(key))
      if (unknown.length > 0) {
        throw new Error(`unknown template fills: ${unknown.join(', ')}`)
      }
    }
    const prompt = applyFills(template.prompt, fills)
    return this.start({
      sessionId: input.sessionId,
      ...(input.label ? { label: input.label } : {}),
      ...(input.resources || template.resources
        ? { resources: { ...template.resources, ...input.resources } }
        : {}),
      prompt,
      templateId,
    })
  }

  /**
   * Observe one run's summary on every progress change.
   *
   * The design-tree adapter needs sub-progress before the run is terminal; the
   * polling `/workflow/runs` endpoint exists for the panel, not for a server-side
   * mapper. Returns an unsubscribe function.
   */
  watch(runId: string, listener: (run: WorkflowRunSummary) => void): () => void {
    const run = this.runs.get(runId)
    if (!run) throw new Error(`workflow run not found: ${runId}`)
    const set = this.observers.get(runId) ?? new Set<(run: WorkflowRunSummary) => void>()
    set.add(listener)
    this.observers.set(runId, set)
    listener({ ...run })
    return () => {
      const current = this.observers.get(runId)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.observers.delete(runId)
    }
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

  /**
   * Resolve when the run reaches a terminal state (or immediately if it already
   * has). Rejects for an unknown run id — a caller waiting on a typo would
   * otherwise hold the turn forever.
   */
  wait(runId: string): Promise<WorkflowRunSummary> {
    const summary = this.runs.get(runId)
    if (!summary) return Promise.reject(new Error(`workflow run not found: ${runId}`))
    if (isTerminal(summary.status)) return Promise.resolve(summary)
    const deferred = this.settled.get(runId)
    if (!deferred) return Promise.resolve(summary)
    return deferred.promise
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
    // A node that outlived the run (its sibling failed, or a stop raced it) must
    // not rewrite the stored snapshot: the terminal settlement is the last word,
    // and a late `running` row would put a spinner back on a finished task.
    if (isTerminal(run.status)) return
    const wasQueued = run.status === 'queued'
    run.nodes = snapshot.nodes
    run.progress = snapshot.progress
    if (snapshot.subProgress && snapshot.subProgress.length > 0) {
      run.subProgress = snapshot.subProgress
      run.progressBasis = snapshot.progressBasis ?? 'subnodes'
    } else {
      delete run.subProgress
      delete run.progressBasis
    }
    if (snapshot.currentNodeId !== undefined) run.currentNodeId = snapshot.currentNodeId
    else delete run.currentNodeId
    if (wasQueued) run.status = 'running'
    // Node-level progress is not an event the contract carries (web polls
    // `getRun` for it); only the queued → running edge is worth emitting.
    if (wasQueued) this.emit(runId)
    this.notify(runId)
  }

  private finish(
    runId: string,
    result: {
      status: 'completed' | 'failed' | 'cancelled'
      outputs?: Record<string, unknown>
      error?: string
      /** How to label rows interrupted by a timeout, when this is one. */
      settleReason?: string
    },
    notify: 'none' | 'wake',
  ): void {
    const run = this.runs.get(runId)
    if (!run) return
    run.status = result.status
    const endedAt = new Date().toISOString()
    run.endedAt = endedAt
    if (result.outputs) run.outputs = result.outputs
    if (result.error) run.error = result.error

    // Only a run that ends on purpose or on an error can leave work mid-flight.
    // Settle HERE, not in the executor: rows must reach observers together with
    // the terminal status, or a frame with `skipped` rows on a still-"running"
    // run makes the design tree read them as dependency-blocked for one write.
    if (result.status !== 'completed') {
      const reason =
        result.settleReason ?? (result.status === 'cancelled' ? '运行已取消' : '运行已中止')
      settleRows(run.nodes ?? [], endedAt, reason)
      if (run.subProgress) settleRows(run.subProgress, endedAt, reason)
      run.progress =
        run.progressBasis === 'subnodes' && run.subProgress && run.subProgress.length > 0
          ? countSubProgress(run.subProgress)
          : computeProgress(run.nodes ?? [])
    }

    // A cancelled run is a user decision; waking the model to report it would
    // be noise. Completed and failed runs are exactly what the caller asked to
    // hear about.
    if (notify === 'wake' && run.status !== 'cancelled' && this.deps.wake) {
      const woke = this.deps.wake(wakeMessage(run), run.sessionId)
      if (woke.ok) run.notified = true
      else run.wakeError = woke.reason ?? 'wake-up refused'
    } else if (notify === 'wake' && run.status !== 'cancelled') {
      run.wakeError = 'this process has no run slot'
    }

    this.emit(runId)
    this.notify(runId)

    const deferred = this.settled.get(runId)
    this.settled.delete(runId)
    // A shallow copy: the stored summary is the live object the panel reads, and
    // a waiter must not observe later edits through it.
    deferred?.resolve({ ...run })
  }

  private emit(runId: string): void {
    const run = this.runs.get(runId)
    if (run) this.deps.emitStatus(run)
  }

  private notify(runId: string): void {
    const run = this.runs.get(runId)
    const listeners = this.observers.get(runId)
    if (!run || !listeners) return
    for (const listener of listeners) listener({ ...run })
  }
}

/** The model reads this in its next turn; keep it useful but bounded. */
const WAKE_REPORT_MAX = 6000

function outputText(run: WorkflowRunSummary): string {
  const outputs = run.outputs ?? {}
  const first = outputs.report ?? Object.values(outputs)[0]
  if (typeof first === 'string') return first
  if (first == null) return ''
  try {
    return JSON.stringify(first)
  } catch {
    return String(first)
  }
}

function elapsedLabel(run: WorkflowRunSummary): string {
  const end = run.endedAt ? Date.parse(run.endedAt) : NaN
  const start = Date.parse(run.createdAt)
  if (!Number.isFinite(end) || !Number.isFinite(start)) return '未知'
  const seconds = Math.max(0, Math.round((end - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`
}

/**
 * The audit run's wake-up: a SUMMARY, never the report body.
 *
 * The orchestrator ends with a small JSON object (report path, counts,
 * coverage, top risks). Reading it back here is what keeps the conversation at
 * "one short message" instead of a 100 KB report pasted into the transcript —
 * the body lives on disk under `.waw/audits/`.
 */
function auditWakeMessage(run: WorkflowRunSummary, label: string): string {
  const result = run.outputs?.result as { orchestration?: { text?: unknown } } | undefined
  const text = typeof result?.orchestration?.text === 'string' ? result.orchestration.text : ''
  const summary = parseAuditSummary(text)
  if (!summary) {
    const fallback = clipText(outputText(run), AUDIT_WAKE_MAX)
    return [
      `[audit] 规划前审计完成：${label}`,
      `状态：completed · 用时：${elapsedLabel(run)}`,
      '摘要：',
      fallback || '（无输出）',
      '（编排 Agent 没有返回约定的摘要 JSON；完整内容见「任务」面板。）',
    ].join('\n')
  }
  const by = summary.bySeverity
  const counts = summary.counts
  const sev = by
    ? `（P0 ${by.P0 ?? 0} / P1 ${by.P1 ?? 0} / P2 ${by.P2 ?? 0} / P3 ${by.P3 ?? 0}）`
    : ''
  const lines = [
    `[audit] 规划前审计完成：${label}`,
    `状态：completed · 用时：${elapsedLabel(run)}`,
    `报告：${summary.reportPath ?? '（未给出路径）'}`,
    `发现：确认 ${counts?.confirmed ?? 0}${sev} · 争议 ${counts?.disputed ?? 0} · 既有 ${counts?.predates ?? 0}`,
    ...(summary.coverage ? [`覆盖：${summary.coverage}`] : []),
    ...(summary.topRisks.length > 0
      ? ['Top 风险：', ...summary.topRisks.slice(0, 5).map((risk) => `- ${risk}`)]
      : []),
    '（报告正文已落盘；节点进度见「任务」面板。下一份计划的第一个定位待办引用报告路径与发现编号。）',
  ]
  return clipText(lines.join('\n'), AUDIT_WAKE_MAX)
}

interface AuditSummary {
  reportPath?: string
  counts?: { confirmed?: number; disputed?: number; predates?: number }
  bySeverity?: { P0?: number; P1?: number; P2?: number; P3?: number }
  coverage?: string
  topRisks: string[]
}

function parseAuditSummary(raw: string): AuditSummary | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const reportPath =
    typeof record.reportPath === 'string' && record.reportPath.trim()
      ? record.reportPath.trim()
      : undefined
  const countsRaw =
    record.counts && typeof record.counts === 'object'
      ? (record.counts as Record<string, unknown>)
      : undefined
  const counts = countsRaw
    ? {
        ...(typeof countsRaw.confirmed === 'number' ? { confirmed: countsRaw.confirmed } : {}),
        ...(typeof countsRaw.disputed === 'number' ? { disputed: countsRaw.disputed } : {}),
        ...(typeof countsRaw.predates === 'number' ? { predates: countsRaw.predates } : {}),
      }
    : undefined
  const byRaw =
    countsRaw && countsRaw.bySeverity && typeof countsRaw.bySeverity === 'object'
      ? (countsRaw.bySeverity as Record<string, unknown>)
      : undefined
  const bySeverity = byRaw
    ? {
        ...(typeof byRaw.P0 === 'number' ? { P0: byRaw.P0 } : {}),
        ...(typeof byRaw.P1 === 'number' ? { P1: byRaw.P1 } : {}),
        ...(typeof byRaw.P2 === 'number' ? { P2: byRaw.P2 } : {}),
        ...(typeof byRaw.P3 === 'number' ? { P3: byRaw.P3 } : {}),
      }
    : undefined
  const coverage =
    typeof record.coverage === 'string' && record.coverage.trim()
      ? record.coverage.trim()
      : undefined
  const topRisks = Array.isArray(record.topRisks)
    ? record.topRisks
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .map((item) => item.trim())
    : []
  // A JSON object with none of the agreed fields is not a summary.
  if (!reportPath && !counts && !coverage && topRisks.length === 0) return null
  return {
    ...(reportPath ? { reportPath } : {}),
    ...(counts ? { counts } : {}),
    ...(bySeverity ? { bySeverity } : {}),
    ...(coverage ? { coverage } : {}),
    topRisks,
  }
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…（已截断）` : text
}

/** The audit wake-up is a summary: one short message, never the report body. */
const AUDIT_WAKE_MAX = 1500

function wakeMessage(run: WorkflowRunSummary): string {
  const label = run.label || run.templateId || run.id
  if (run.status === 'failed') {
    return [
      `[workflow] 任务失败：${label}`,
      `原因：${run.error ?? '未知错误'}`,
      '可在「任务」面板查看节点进度，必要时修正后重跑。',
    ].join('\n')
  }
  if (run.templateId === PREFLIGHT_AUDIT_TEMPLATE_ID) return auditWakeMessage(run, label)
  const report = outputText(run)
  const clipped =
    report.length > WAKE_REPORT_MAX
      ? `${report.slice(0, WAKE_REPORT_MAX)}\n…（已截断，完整内容在任务面板）`
      : report
  return [
    `[explore] 代码探索完成：${label}`,
    `状态：completed · 用时：${elapsedLabel(run)}`,
    '报告：',
    clipped || '（无输出）',
    '（完整节点进度见「任务」面板；结论请用 code::map / rg 核实到 file:line。）',
  ].join('\n')
}

function isTerminal(status: WorkflowRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}
