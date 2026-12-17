/**
 * `DynamicAgents`: a workflow node whose orchestrator dispatches NEW child agents
 * while it runs.
 *
 * WHY THIS IS NOT A GRAPH BUILDER
 *
 * The outer graph is static and validated before the run starts; what an audit
 * needs to dispatch (which axes, how many votes per candidate) is only known
 * after reading the code. So the graph stays fixed — input → this node → output —
 * and the node owns a POOL of dynamic nodes the orchestrator creates through an
 * injected `agent::dispatch` tool. Children may dispatch further children up to
 * `max_depth`, bounded by `max_concurrent` and `max_nodes`.
 *
 * ISOLATION
 *
 * Every dynamic node is an isolated nested turn: no parent history, no message
 * back into the conversation. The dispatch tool is a run-local tool
 * (`BundledNestedInput.extraTools`), so the conversation and any concurrent run
 * never see it and it disappears with the child that held it.
 *
 * READ-ONLY BY DEFAULT
 *
 * An audit must not change what it audits. Sub-agents get the write / patch /
 * orchestration tools denied by default (`DEFAULT_SUBAGENT_DENY_TOOLS`); the
 * orchestrator keeps `fs::write_file` because it writes the report, and loses
 * everything that could start another run or ask a human.
 */
import type { BundledNestedInput, BundledNestedResult } from '../../../plugin/bundled.js'
import type { NodeExecContext } from '../exec-context.js'
import type { SubProgressRow } from '../progress.js'
import {
  createDispatchTool,
  type DispatchLimits,
  type DispatchPoolPort,
  type DispatchResult,
  type DispatchTask,
  type DynamicCounts,
  type DynamicNodeState,
  type DynamicNodeView,
} from './tool.js'

const DEFAULT_MAX_CONCURRENT = 3
const DEFAULT_MAX_NODES = 24
const DEFAULT_MAX_DEPTH = 2
const DEFAULT_WAIT_TIMEOUT_SEC = 600
const MAX_CONCURRENT_CAP = 6
const MAX_NODES_CAP = 100
const MAX_DEPTH_CAP = 5
const WAIT_TIMEOUT_CAP_SEC = 3600

/** Owner id of nodes the orchestrator dispatched (no parent dynamic node). */
const ORCHESTRATOR_OWNER = '__orchestrator'

const NOTE_MAX = 600
const TEXT_VIEW_MAX = 1200
const REPORT_TEXT_MAX = 8000

/**
 * Sub-agents are read-only: an audit must not change what it audits.
 * `deny_tools` on the node replaces this list when it is non-empty.
 */
export const DEFAULT_SUBAGENT_DENY_TOOLS: readonly string[] = [
  'fs::write_file',
  'fs::mkdir',
  'fs::remove',
  'fs::move',
  'cmd::apply_patch',
  'shell::register',
  'workflow::*',
  'cmd::subagent',
  'cmd::scheduler',
  'cmd::design::*',
  'cmd::plan::*',
  'cmd::goal::*',
  'misc::ask_human',
  'ui::present',
  'cmd::task',
]

/**
 * The orchestrator keeps `fs::write_file` (it writes the report) and loses
 * everything that could start another run, touch a plan/goal, or ask a human.
 */
export const ORCHESTRATOR_DENY_TOOLS: readonly string[] = [
  'fs::remove',
  'fs::move',
  'cmd::apply_patch',
  'shell::register',
  'workflow::*',
  'cmd::subagent',
  'cmd::scheduler',
  'cmd::design::*',
  'cmd::plan::*',
  'cmd::goal::*',
  'misc::ask_human',
  'ui::present',
  'cmd::task',
]

interface DynNode {
  id: string
  /** The dispatcher that created this node (ORCHESTRATOR_OWNER or a node id). */
  ownerId: string
  depth: number
  title?: string
  prompt: string
  system?: string
  state: DynamicNodeState
  attempts: number
  text?: string
  error?: string
  startedAt?: string
  endedAt?: string
  children: string[]
  /** Ids that must complete before this node may start. */
  dependsOn: string[]
}

const nowIso = (): string => new Date().toISOString()

function asString(value: unknown): string {
  return value == null ? '' : String(value)
}

function clip(text: string, max = NOTE_MAX): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function resolveDenyTools(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const list = raw
      .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      .map((v) => v.trim())
    if (list.length > 0) return list
  }
  return [...DEFAULT_SUBAGENT_DENY_TOOLS]
}

interface PoolDeps {
  nested: NodeExecContext['nested']
  signal: AbortSignal
  sessionId?: string
  modelId?: string
  denyTools: string[]
  runId: string
  nodeId: string
  report: (rows: SubProgressRow[]) => void
}

/**
 * The dynamic node pool: dispatch validation, a concurrency semaphore, depth
 * limits, per-node progress rows and the waiters `agent::dispatch` blocks on.
 */
class DynamicPool implements DispatchPoolPort {
  private readonly nodes = new Map<string, DynNode>()
  private readonly order: string[] = []
  private readonly running = new Set<string>()
  private readonly waiters = new Set<() => void>()
  private stopped = false
  private seq = 0

  constructor(
    private readonly deps: PoolDeps,
    readonly limits: DispatchLimits,
  ) {}

  dispatch(tasks: DispatchTask[], fromDepth: number, ownerId: string): DispatchResult {
    if (this.stopped) {
      return { ok: false, error: 'agent::dispatch: 本次运行已停止，不再接受新节点' }
    }
    if (this.deps.signal.aborted) {
      return { ok: false, error: 'agent::dispatch: 运行已取消' }
    }
    const depth = fromDepth + 1
    if (depth > this.limits.maxDepth) {
      return {
        ok: false,
        error: `agent::dispatch: 层级超限（depth=${depth} > max_depth=${this.limits.maxDepth}）`,
      }
    }
    if (this.nodes.size + tasks.length > this.limits.maxNodes) {
      return {
        ok: false,
        error: `agent::dispatch: 总数超限（已下发 ${this.nodes.size}，再下发 ${tasks.length} 超过 max_nodes=${this.limits.maxNodes}）`,
      }
    }
    // Validate ids first: a dispatch is all-or-nothing.
    const ids: string[] = []
    const seen = new Set<string>()
    for (const task of tasks) {
      let id = task.id?.trim() ?? ''
      if (!id) {
        do {
          this.seq += 1
          id = `d${this.seq}`
        } while (this.nodes.has(id) || seen.has(id))
      }
      if (this.nodes.has(id) || seen.has(id)) {
        return { ok: false, error: `agent::dispatch: 节点 id 重复：${id}` }
      }
      // A dependency must already exist, or sit EARLIER in this batch. One
      // rule, and cycles / self-dependencies become unrepresentable.
      for (const dep of task.dependsOn ?? []) {
        if (dep === id) {
          return { ok: false, error: `agent::dispatch: 节点 ${id} 不能依赖自己` }
        }
        if (!this.nodes.has(dep) && !seen.has(dep)) {
          return {
            ok: false,
            error: `agent::dispatch: 节点 ${id} 的依赖 ${dep} 不存在或排在本批之后（只能依赖已提交的节点，或本批中排在前面的节点）`,
          }
        }
      }
      seen.add(id)
      ids.push(id)
    }
    tasks.forEach((task, i) => {
      const id = ids[i]!
      const dependsOn = task.dependsOn ?? []
      const node: DynNode = {
        id,
        ownerId,
        depth,
        ...(task.title ? { title: task.title } : {}),
        prompt: task.prompt,
        ...(task.system ? { system: task.system } : {}),
        state: dependsOn.length > 0 ? 'blocked' : 'queued',
        attempts: 0,
        children: [],
        dependsOn,
      }
      this.nodes.set(id, node)
      this.order.push(id)
      if (ownerId !== ORCHESTRATOR_OWNER) this.nodes.get(ownerId)?.children.push(id)
    })
    this.report()
    this.pump()
    const counts = this.counts()
    return {
      ok: true,
      accepted: ids,
      queued: counts.queued,
      running: counts.running,
      limits: this.limits,
    }
  }

  async wait(
    ownerId: string,
    ids: string[] | undefined,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<{ settled: boolean; nodes: DynamicNodeView[]; counts: DynamicCounts }> {
    const targets =
      ids && ids.length > 0
        ? ids.map((id) => this.nodes.get(id)).filter((n): n is DynNode => !!n)
        : this.descendants(ownerId)
    const settled = (): boolean =>
      targets.every((n) => n.state === 'completed' || n.state === 'failed' || n.state === 'skipped')
    if (!settled()) await this.awaitUntil(settled, timeoutMs, signal)
    return {
      settled: settled(),
      nodes: targets.map((n) => this.view(n)),
      counts: this.counts(),
    }
  }

  snapshot(): { counts: DynamicCounts; nodes: DynamicNodeView[] } {
    return {
      counts: this.counts(),
      nodes: this.order.map((id) => this.view(this.nodes.get(id)!)),
    }
  }

  /** Refuse new nodes and settle everything still queued or blocked as failed. */
  stop(reason: string): void {
    this.stopped = true
    const at = nowIso()
    for (const id of this.order) {
      const node = this.nodes.get(id)!
      if (node.state !== 'queued' && node.state !== 'blocked') continue
      node.state = 'failed'
      node.error = reason
      node.endedAt = at
    }
    this.report()
  }

  /** Wait until nothing is queued, blocked or running (children may still be dispatching). */
  async drain(signal: AbortSignal): Promise<void> {
    const idle = (): boolean =>
      !this.order.some((id) => {
        const s = this.nodes.get(id)!.state
        return s === 'queued' || s === 'blocked' || s === 'running'
      })
    this.releaseDependents()
    this.failStuckBlocked()
    if (!idle()) await this.awaitUntil(idle, null, signal)
  }

  private pump(): void {
    if (this.stopped) return
    this.releaseDependents()
    this.failStuckBlocked()
    while (this.running.size < this.limits.maxConcurrent) {
      const next = this.order.map((id) => this.nodes.get(id)!).find((n) => n.state === 'queued')
      if (!next) break
      this.start(next)
    }
  }

  /**
   * Move blocked nodes whose dependencies are done: a node whose dependency
   * failed can never run, so it is settled as `skipped` with the reason; a node
   * whose dependencies all completed is queued for the next free slot.
   */
  private releaseDependents(): void {
    let changed = false
    for (const id of this.order) {
      const node = this.nodes.get(id)!
      if (node.state !== 'blocked') continue
      const deps = node.dependsOn.map((dep) => this.nodes.get(dep)!)
      const bad = deps.find((d) => d.state === 'failed' || d.state === 'skipped')
      if (bad) {
        node.state = 'skipped'
        node.error = `依赖节点失败：${bad.id}`
        node.endedAt = nowIso()
        changed = true
        continue
      }
      if (deps.every((d) => d.state === 'completed')) {
        node.state = 'queued'
        changed = true
      }
    }
    if (changed) this.report()
  }

  /** A blocked node with nothing left to run it can never start — say so. */
  private failStuckBlocked(): void {
    const busy = this.order.some((id) => {
      const s = this.nodes.get(id)!.state
      return s === 'queued' || s === 'running'
    })
    if (busy) return
    let changed = false
    for (const id of this.order) {
      const node = this.nodes.get(id)!
      if (node.state !== 'blocked') continue
      node.state = 'failed'
      node.error = '依赖未满足，节点未能开始'
      node.endedAt = nowIso()
      changed = true
    }
    if (changed) this.report()
  }

  private start(node: DynNode): void {
    node.state = 'running'
    node.attempts += 1
    node.startedAt = nowIso()
    this.running.add(node.id)
    this.report()
    void this.runNode(node).finally(() => {
      this.running.delete(node.id)
      this.pump()
    })
  }

  private async runNode(node: DynNode): Promise<void> {
    const extra =
      node.depth < this.limits.maxDepth ? [createDispatchTool(this, node.depth, node.id)] : []
    const input: BundledNestedInput = {
      prompt: node.prompt,
      ...(node.system ? { system: node.system } : {}),
      ...(this.deps.modelId ? { modelId: this.deps.modelId } : {}),
      ...(this.deps.sessionId ? { sessionId: this.deps.sessionId } : {}),
      origin: {
        kind: 'workflow',
        runId: this.deps.runId,
        nodeId: this.deps.nodeId,
        role: 'dag-unit',
        unitId: node.id,
      },
      ...(this.deps.denyTools.length > 0 ? { denyTools: this.deps.denyTools } : {}),
      ...(extra.length > 0 ? { extraTools: extra } : {}),
    }
    let result: BundledNestedResult
    try {
      result = await this.deps.nested(input, this.deps.signal)
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    node.endedAt = nowIso()
    if (this.deps.signal.aborted) {
      node.state = 'failed'
      node.error = 'run cancelled or timed out'
    } else if (result.ok) {
      node.state = 'completed'
      node.text = result.text ?? ''
    } else {
      node.state = 'failed'
      node.error = clip(result.error?.trim() || '子 Agent 失败')
    }
    this.report()
  }

  private report(): void {
    this.deps.report(this.order.map((id) => this.rowOf(this.nodes.get(id)!)))
    for (const check of [...this.waiters]) check()
  }

  private rowOf(node: DynNode): SubProgressRow {
    const status = {
      queued: 'pending',
      blocked: 'pending',
      running: 'running',
      completed: 'completed',
      failed: 'failed',
      skipped: 'skipped',
    } as const
    return {
      id: node.id,
      parentId: node.ownerId === ORCHESTRATOR_OWNER ? this.deps.nodeId : node.ownerId,
      ...(node.title ? { label: node.title } : {}),
      role: 'dynamic',
      status: status[node.state],
      attempts: node.attempts,
      ...(node.startedAt ? { startedAt: node.startedAt } : {}),
      ...(node.endedAt ? { endedAt: node.endedAt } : {}),
      ...(node.error ? { error: node.error } : {}),
    }
  }

  private view(node: DynNode): DynamicNodeView {
    return {
      id: node.id,
      parentId: node.ownerId === ORCHESTRATOR_OWNER ? this.deps.nodeId : node.ownerId,
      depth: node.depth,
      ...(node.title ? { title: node.title } : {}),
      state: node.state,
      attempts: node.attempts,
      ...(node.text ? { text: clip(node.text, TEXT_VIEW_MAX) } : {}),
      ...(node.error ? { error: node.error } : {}),
      ...(node.dependsOn.length > 0 ? { dependsOn: [...node.dependsOn] } : {}),
    }
  }

  private counts(): DynamicCounts {
    const all = this.order.map((id) => this.nodes.get(id)!)
    const count = (s: DynamicNodeState): number => all.filter((n) => n.state === s).length
    return {
      total: all.length,
      completed: count('completed'),
      failed: count('failed'),
      skipped: count('skipped'),
      running: count('running'),
      queued: count('queued') + count('blocked'),
    }
  }

  /** A dispatcher's own nodes plus everything they dispatched, recursively. */
  private descendants(ownerId: string): DynNode[] {
    const out: DynNode[] = []
    const stack: string[] = []
    for (const id of this.order) {
      const node = this.nodes.get(id)!
      if (node.ownerId === ownerId) stack.push(id)
    }
    while (stack.length > 0) {
      const id = stack.pop()!
      const node = this.nodes.get(id)!
      out.push(node)
      for (const child of node.children) stack.push(child)
    }
    return out
  }

  private awaitUntil(
    pred: () => boolean,
    timeoutMs: number | null,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (pred()) return Promise.resolve(true)
    if (signal.aborted) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (value: boolean): void => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.waiters.delete(check)
        resolve(value)
      }
      const check = (): void => {
        if (pred()) finish(true)
      }
      const onAbort = (): void => finish(pred())
      if (timeoutMs !== null) timer = setTimeout(() => finish(pred()), Math.max(0, timeoutMs))
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiters.add(check)
      check()
    })
  }
}

function reportText(
  orchestration: BundledNestedResult,
  snapshot: { counts: DynamicCounts; nodes: DynamicNodeView[] },
): string {
  const { counts, nodes } = snapshot
  const lines = nodes.map((node) => {
    const title = node.title ?? node.id
    const suffix = node.error ? `：${clip(node.error, 200)}` : ''
    return `- [${node.state}] ${title}（${node.id}，depth ${node.depth}）${suffix}`
  })
  const header =
    `动态子 Agent ${counts.completed}/${counts.total} 完成` +
    `${counts.failed > 0 ? `，${counts.failed} 失败` : ''}` +
    `${counts.skipped > 0 ? `，${counts.skipped} 跳过（依赖失败）` : ''}`
  const tail = [header, ...(lines.length > 0 ? lines : ['- 本次没有下发动态子 Agent'])].join('\n')
  const text = orchestration.text?.trim()
  return text ? `${clip(text, REPORT_TEXT_MAX)}\n\n${tail}` : tail
}

export async function executeDynamicAgents(
  inputs: Record<string, unknown>,
  ctx: NodeExecContext,
): Promise<unknown[]> {
  const prompt = asString(inputs.prompt).trim()
  if (!prompt) throw new Error('DynamicAgents node: prompt required')
  const system = asString(inputs.system).trim()
  const modelId = asString(inputs.model_id).trim()
  const limits: DispatchLimits = {
    maxConcurrent: clampInt(inputs.max_concurrent, DEFAULT_MAX_CONCURRENT, 1, MAX_CONCURRENT_CAP),
    maxNodes: clampInt(inputs.max_nodes, DEFAULT_MAX_NODES, 1, MAX_NODES_CAP),
    maxDepth: clampInt(inputs.max_depth, DEFAULT_MAX_DEPTH, 0, MAX_DEPTH_CAP),
    waitTimeoutSec: clampInt(
      inputs.wait_timeout_sec,
      DEFAULT_WAIT_TIMEOUT_SEC,
      1,
      WAIT_TIMEOUT_CAP_SEC,
    ),
  }
  const denyTools = resolveDenyTools(inputs.deny_tools)
  const pool = new DynamicPool(
    {
      nested: ctx.nested,
      signal: ctx.signal,
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      ...(modelId ? { modelId } : {}),
      denyTools,
      runId: ctx.runId,
      nodeId: ctx.nodeId,
      report: (rows) => ctx.reportSubProgress?.(rows),
    },
    limits,
  )

  const orchestrationTool = createDispatchTool(pool, 0, ORCHESTRATOR_OWNER)
  let orchestration: BundledNestedResult
  try {
    orchestration = await ctx.nested(
      {
        prompt,
        ...(system ? { system } : {}),
        ...(modelId ? { modelId } : {}),
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        origin: { kind: 'workflow', runId: ctx.runId, nodeId: ctx.nodeId },
        denyTools: [...ORCHESTRATOR_DENY_TOOLS],
        extraTools: [orchestrationTool],
      },
      ctx.signal,
    )
  } catch (err) {
    orchestration = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (ctx.signal.aborted) throw new Error('run cancelled or timed out')

  if (!orchestration.ok) {
    pool.stop(`编排 Agent 失败，未派发：${clip(orchestration.error ?? '未知错误', 200)}`)
  }
  await pool.drain(ctx.signal)
  if (ctx.signal.aborted) throw new Error('run cancelled or timed out')

  const snapshot = pool.snapshot()
  const counts = snapshot.counts
  const allSubagentsFailed = counts.failed > 0 && counts.completed === 0
  const ok = orchestration.ok && !allSubagentsFailed
  const message = ok
    ? 'ok'
    : orchestration.ok
      ? `所有动态子 Agent 都失败（${counts.failed}/${counts.total}）`
      : orchestration.error?.trim() || '编排 Agent 失败'

  const result = {
    ok,
    orchestration: {
      ok: orchestration.ok,
      text: orchestration.text ?? '',
      ...(orchestration.error ? { error: orchestration.error } : {}),
      ...(orchestration.empty ? { empty: true } : {}),
      ...(orchestration.toolCalls !== undefined ? { toolCalls: orchestration.toolCalls } : {}),
    },
    nodes: snapshot.nodes,
    counts,
  }
  return [result, reportText(orchestration, snapshot), message]
}
