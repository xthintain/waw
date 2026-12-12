/**
 * 设计树的读写门面：纯规则（tree.ts） + `.waw/design` 落盘 + 变更广播。
 *
 * 模型工具与桌面宿主路由（打回）都通过它改树，所以「保存后谁会收到
 * design_tree_updated」只有一个答案。验证也在这里串起来：结构检查、启动
 * 工作流、写 running、等结果、写 passed/failed —— 每一步都经过同一把每会话
 * 串行锁，避免「确认」和「验证落盘」互相覆盖。
 *
 * `revision` 只随节点变化 +1；验证结论写入不算变化（见 tree.ts）。
 */
import { randomUUID } from 'node:crypto'
import type {
  DesignExecution,
  DesignExecutionEntry,
  DesignIssue,
  DesignNode,
  DesignNodeStatus,
  DesignTree,
  DesignVerifiedFeature,
} from '@waw/shared-types'
import { sessionKey } from '../session-file.js'
import { buildDesignDag, normalizeMaxConcurrent } from './run/dag-spec.js'
import { buildExecutionPlan } from './run/plan.js'
import { DESIGN_RUN_TEMPLATE_ID, type DesignRunPort, type DesignRunSummary } from './run/ports.js'
import { applyRunToExecution } from './run/run-mapping.js'
import { readDesignTree, writeDesignTree } from './store.js'
import {
  addNode,
  closeGate,
  completeNode,
  confirmNodes,
  createDesignTree,
  deleteNode,
  moveNode,
  nextNode,
  pathOf,
  rejectNode,
  startNode,
  structuralIssues,
  updateNode,
  type DesignMutation,
} from './tree.js'
import {
  carriedFeatures,
  dirtyFeatures,
  mergeOutcomeFeatures,
  verificationForModel,
} from './verification-plan.js'

/** 树变了：`tree === null` 表示被清除。 */
export type DesignChange = (tree: DesignTree | null, sessionId?: string) => void

export type DesignVerifierOutcome = {
  ok: boolean
  checked: number
  issues: DesignIssue[]
  error?: string
  /** 每个功能的结论；增量验证用它合并「本轮重验」与「沿用上次」。 */
  features?: Record<string, DesignVerifiedFeature>
}

/** 增量验证的输入：本轮要重验的功能，加上其余功能的上次结论。 */
export type DesignVerifierScope = {
  features: DesignNode[]
  carried: Record<string, DesignVerifiedFeature>
}

export type DesignVerifierStart =
  { ok: true; runId: string; result: Promise<DesignVerifierOutcome> } | { ok: false; error: string }

/**
 * The verification workflow, as a port. The design-tree module declares this
 * shape locally instead of importing the workflow plugin, so either module can
 * be unloaded without the other failing to compile (the same arrangement
 * plan ↔ spec uses).
 */
export interface DesignVerifier {
  start(
    tree: DesignTree,
    sessionId: string,
    scope?: DesignVerifierScope,
  ): Promise<DesignVerifierStart>
}

export interface DesignServiceResult {
  ok: boolean
  tree?: DesignTree | null
  error?: string
  issues?: DesignIssue[]
  deleted?: number
  confirmed?: number
}

export interface OpenDesignInput {
  title: string
  objective?: string
}

export interface AddDesignNodeInput {
  parentId?: string | null
  kind: 'module' | 'feature' | 'capability' | 'description'
  title: string
  tag: string
  dependsOn?: string[]
}

export interface UpdateDesignNodeInput {
  nodeId: string
  title?: string
  tag?: string
  kind?: 'module' | 'feature' | 'capability' | 'description'
  dependsOn?: string[]
}

/**
 * The workflow run registry, resolved lazily.
 *
 * A provider instead of the registry itself: the workflow module is an optional
 * plugin, so it may be enabled after this service was created (and disabled
 * again). Resolving at `startExecution` time is what lets `/modules` control it.
 */
export type DesignRunProvider = () => DesignRunPort | undefined

export interface StartDesignExecutionInput {
  maxConcurrent?: number
  testCommand?: string
  /** Block until the run reaches a terminal state (model tool `wait`). */
  wait?: boolean
}

export interface DesignService {
  read(sessionId?: string): Promise<DesignTree | null>
  open(input: OpenDesignInput, sessionId?: string): Promise<DesignServiceResult>
  addNode(input: AddDesignNodeInput, sessionId?: string): Promise<DesignServiceResult>
  updateNode(input: UpdateDesignNodeInput, sessionId?: string): Promise<DesignServiceResult>
  moveNode(
    input: { nodeId: string; parentId: string | null },
    sessionId?: string,
  ): Promise<DesignServiceResult>
  deleteNode(nodeId: string, sessionId?: string): Promise<DesignServiceResult>
  startNode(nodeId: string, sessionId?: string): Promise<DesignServiceResult>
  completeNode(
    input: { nodeId: string; note?: string },
    sessionId?: string,
  ): Promise<DesignServiceResult>
  /** Model tool: confirm finished nodes; already-done ids are no-ops. */
  confirmNodes(nodeIds: string[], sessionId?: string): Promise<DesignServiceResult>
  /** User-only (panel): send a node back for more work. */
  rejectNode(nodeId: string, note?: string, sessionId?: string): Promise<DesignServiceResult>
  /** 完整性验证：默认只重验变化/未通过的功能；`full` 强制整棵树。 */
  verify(sessionId?: string, options?: { full?: boolean }): Promise<DesignServiceResult>
  /** Parallel implementation of the executable leaves, with dependency blocking. */
  startExecution(input: StartDesignExecutionInput, sessionId?: string): Promise<DesignServiceResult>
  cancelExecution(sessionId?: string): Promise<DesignServiceResult>
  close(status: 'active' | 'done', sessionId?: string): Promise<DesignServiceResult>
  clear(sessionId?: string): Promise<DesignServiceResult>
}

const now = () => new Date().toISOString()

export function createDesignService(
  workspaceRoot: string,
  onChange?: DesignChange,
  verifier?: DesignVerifier,
  runProvider?: DesignRunProvider,
): DesignService {
  /**
   * Verification runs live in the workflow module's memory, never on disk. A
   * tree read back with `running` that this process is not waiting on is
   * therefore a run that died with a previous process (or a conversation that
   * was stopped mid-verify). Reporting it as still running would block `verify`
   * and `close` forever, so it is read as failed and the next verify starts a
   * fresh run. The id is dropped from this set only after the verdict is
   * written, so a live run is never mistaken for a dead one.
   */
  const activeVerifications = new Set<string>()

  /**
   * Executions live in memory too. The tree only carries their snapshot, so a
   * `running` execution this process is not driving is an interrupted one —
   * read back as such rather than blocking every future run.
   */
  const activeExecutions = new Set<string>()
  const liveRuns = new Map<string, { id: string; runId: string; promise: Promise<void> }>()

  const read = async (sessionId?: string): Promise<DesignTree | null> => {
    const stored = await readDesignTree(workspaceRoot, sessionId)
    if (!stored) return stored
    let tree = stored

    const verification = tree.verification
    if (
      verification?.status === 'running' &&
      !(verification.runId && activeVerifications.has(verification.runId))
    ) {
      tree = {
        ...tree,
        verification: {
          status: 'failed',
          at: verification.at,
          revision: verification.revision,
          ...(verification.runId ? { runId: verification.runId } : {}),
          checked: verification.checked,
          // Keep the per-feature records: the interruption says nothing about
          // the features that had already passed, and the next verify can carry
          // them instead of paying for the whole tree again.
          ...(verification.features ? { features: verification.features } : {}),
          ...(verification.scope ? { scope: verification.scope } : {}),
          issues: [
            {
              // Not a user-facing failure: the next turn's design-tree snapshot
              // tells the model to verify again. The panel hides this code.
              code: 'interrupted',
              message: '上次完整性验证在运行中被中断（进程重启或对话停止），没有结论',
            },
          ],
        },
      }
    }

    const execution = tree.execution
    if (execution?.status === 'running' && !activeExecutions.has(execution.id)) {
      const at = now()
      tree = {
        ...tree,
        execution: {
          ...execution,
          status: 'interrupted',
          phase: undefined,
          endedAt: execution.endedAt ?? at,
          error: '上次并行实现在运行中被中断（进程重启或对话停止），可重新运行',
          entries: execution.entries.map((entry) =>
            entry.state === 'running'
              ? { ...entry, state: 'failed' as const, endedAt: at, note: '运行被中断' }
              : entry,
          ),
        },
      }
    }
    return tree
  }

  /**
   * One queue per session: a mutation spans read → await disk → write, and two
   * callers in that window (panel confirm + a model tool call) would otherwise
   * start from the same tree and the later write would erase the earlier change.
   */
  const queues = new Map<string, Promise<void>>()
  function serialized<T>(sessionId: string | undefined, run: () => Promise<T>): Promise<T> {
    const key = sessionKey(sessionId)
    const previous = queues.get(key) ?? Promise.resolve()
    const next = previous.then(run, run)
    const tail = next.then(
      () => undefined,
      () => undefined,
    )
    queues.set(key, tail)
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key)
    })
    return next
  }

  const commit = async (tree: DesignTree, sessionId?: string): Promise<DesignServiceResult> => {
    await writeDesignTree(workspaceRoot, tree)
    onChange?.(tree, sessionId)
    return { ok: true, tree }
  }

  const mutate = async (
    operation: (tree: DesignTree) => DesignMutation,
    sessionId?: string,
    options: { allowWhileRunning?: boolean } = {},
  ): Promise<DesignServiceResult> => {
    const snapshot = await read(sessionId)
    if (!snapshot || snapshot.status === 'cleared') {
      return { ok: false, error: '本会话还没有设计树；先用 cmd::design::open 建树' }
    }
    // The run snapshotted the plan; editing it mid-run would make node ids,
    // dependencies and tags disagree with what the agents are doing.
    if (!options.allowWhileRunning && snapshot.execution?.status === 'running') {
      return {
        ok: false,
        error: '并行实现运行中，不能改设计树；先 cmd::design::run action="cancel" 停止',
      }
    }
    // Verification reads the tree as a snapshot; an edit mid-run would make the
    // fingerprints (and therefore the verdict) describe a tree that no longer
    // exists. `read` has already turned dead runs into `failed`, so a status of
    // `running` here is a run this process is actually waiting on.
    if (snapshot.verification?.status === 'running') {
      return {
        ok: false,
        error: '完整性验证运行中，不能改设计树；等它结束后再改（验证本身是阻塞的）',
      }
    }
    const result = operation(snapshot)
    if (!result.ok) return { ok: false, error: result.error }
    const committed = await commit(result.tree, sessionId)
    return {
      ...committed,
      ...(result.deleted === undefined ? {} : { deleted: result.deleted }),
      ...(result.confirmed === undefined ? {} : { confirmed: result.confirmed }),
    }
  }

  /**
   * The tree meaning of one run entry. `null` means "leave this node alone":
   * done/skipped are terminal, and a confirmation that lands mid-run must not be
   * undone by the next progress write.
   */
  const statusForEntry = (
    execution: DesignExecution,
    entry: DesignExecutionEntry,
    node: DesignTree['nodes'][number],
  ): DesignNodeStatus | null => {
    if (node.status === 'done' || node.status === 'skipped') return null
    const stopped = execution.status === 'cancelled' || execution.status === 'interrupted'
    if (stopped) {
      if (entry.state === 'implemented') return 'awaiting_confirmation'
      if (entry.state === 'failed' || entry.state === 'blocked') return 'blocked'
      return 'pending'
    }
    switch (entry.state) {
      case 'running':
        return 'in_progress'
      case 'implemented':
        return 'awaiting_confirmation'
      case 'failed':
      case 'blocked':
        return 'blocked'
      default:
        return 'pending'
    }
  }

  /** Write one execution snapshot plus the node statuses it implies. */
  const writeExecution = async (
    tree: DesignTree,
    execution: DesignExecution,
    sessionId?: string,
  ): Promise<void> => {
    let changed = false
    const nodes = tree.nodes.map((node) => {
      const entry = execution.entries.find((row) => row.nodeId === node.id)
      if (!entry) return node
      const status = statusForEntry(execution, entry, node)
      if (!status) return node
      const note =
        status === 'awaiting_confirmation' || status === 'blocked' ? entry.note : undefined
      if (node.status === status && node.note === note) return node
      changed = true
      const next = { ...node, status, updatedAt: now() }
      if (note) next.note = note
      else delete next.note
      return next
    })
    const next: DesignTree = {
      ...tree,
      nodes,
      execution,
      updatedAt: now(),
      ...(changed ? { revision: tree.revision + 1 } : {}),
    }
    await writeDesignTree(workspaceRoot, next)
    onChange?.(next, sessionId)
  }

  /**
   * Fold one workflow run frame into the tree.
   *
   * Runs through the same per-session queue as user confirmations, so a confirm
   * that lands between two progress writes is not erased. The execution is
   * mapped from the tree's own latest snapshot, not from the one captured at
   * start: flow/progress rows arrive out of order, and the later frame must win.
   * A run whose execution id no longer matches the tree is stale and writes
   * nothing.
   */
  const applyRunSnapshot = async (
    expectedId: string,
    run: DesignRunSummary,
    sessionId?: string,
  ): Promise<void> => {
    await serialized(sessionId, async () => {
      const tree = await read(sessionId)
      if (!tree || tree.status === 'cleared') return
      if (tree.execution?.id !== expectedId) return
      await writeExecution(tree, applyRunToExecution(tree.execution, run), sessionId)
    })
  }

  return {
    read,

    open(input, sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const title = input.title.trim()
        if (!title) return { ok: false, error: '设计树标题不能为空' }
        const existing = await read(sessionId)
        if (existing && existing.status !== 'cleared') {
          return {
            ok: false,
            error: `本会话已有设计树「${existing.title}」（${existing.status}，revision ${existing.revision}）；继续 add_node，或用 close status="done" 收尾后重开`,
          }
        }
        const created = createDesignTree({
          id: randomUUID(),
          sessionId: sessionKey(sessionId),
          title,
          ...(input.objective ? { objective: input.objective } : {}),
          at: now(),
        })
        if (!created.ok) return { ok: false, error: created.error }
        return commit(created.tree, sessionId)
      })
    },

    addNode: (input, sessionId) =>
      serialized(sessionId, () =>
        mutate(
          (tree) =>
            addNode(tree, {
              id: randomUUID(),
              parentId: input.parentId ?? null,
              kind: input.kind,
              title: input.title,
              tag: input.tag,
              ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
              at: now(),
            }),
          sessionId,
        ),
      ),

    updateNode: (input, sessionId) =>
      serialized(sessionId, () =>
        mutate(
          (tree) =>
            updateNode(tree, {
              nodeId: input.nodeId,
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.tag !== undefined ? { tag: input.tag } : {}),
              ...(input.kind !== undefined ? { kind: input.kind } : {}),
              ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
              at: now(),
            }),
          sessionId,
        ),
      ),

    moveNode: (input, sessionId) =>
      serialized(sessionId, () =>
        mutate((tree) => moveNode(tree, { ...input, at: now() }), sessionId),
      ),

    deleteNode: (nodeId, sessionId) =>
      serialized(sessionId, () =>
        mutate((tree) => deleteNode(tree, { nodeId, at: now() }), sessionId),
      ),

    startNode: (nodeId, sessionId) =>
      serialized(sessionId, () =>
        mutate((tree) => startNode(tree, { nodeId, at: now() }), sessionId),
      ),

    completeNode: (input, sessionId) =>
      serialized(sessionId, () =>
        mutate(
          (tree) =>
            completeNode(tree, {
              nodeId: input.nodeId,
              ...(input.note !== undefined ? { note: input.note } : {}),
              at: now(),
            }),
          sessionId,
        ),
      ),

    // Confirmation does not need the tree to be active, and it is allowed while
    // a run is live: statusForEntry leaves `done` alone, so a confirmation that
    // lands mid-run is not undone by the next progress write.
    confirmNodes: (nodeIds, sessionId) =>
      serialized(sessionId, () =>
        mutate((tree) => confirmNodes(tree, { nodeIds, at: now() }), sessionId, {
          allowWhileRunning: true,
        }),
      ),

    rejectNode: (nodeId, note, sessionId) =>
      serialized(sessionId, () =>
        mutate(
          (tree) =>
            rejectNode(tree, {
              nodeId,
              ...(note !== undefined ? { note } : {}),
              at: now(),
            }),
          sessionId,
        ),
      ),

    verify(sessionId, options) {
      type Prepared =
        | { ok: false; result: DesignServiceResult }
        | {
            ok: true
            kind: 'running'
            revision: number
            runId: string
            scope: string[]
            running: Promise<DesignVerifierOutcome>
          }
        | { ok: true; kind: 'passed'; result: DesignServiceResult }

      return serialized(sessionId, async (): Promise<Prepared> => {
        const tree = await read(sessionId)
        if (!tree || tree.status === 'cleared') {
          return { ok: false, result: { ok: false, error: '本会话还没有设计树' } }
        }
        if (tree.status !== 'active') {
          return {
            ok: false,
            result: { ok: false, error: '设计树已结束；先 close status="active"' },
          }
        }
        if (tree.execution?.status === 'running') {
          return {
            ok: false,
            result: { ok: false, error: '并行实现正在运行；停止或等它结束后再 verify' },
          }
        }
        // Scope by run id, not revision: `read` has already turned dead runs
        // into `failed`, so `running` here means this process is waiting on it.
        if (tree.verification?.status === 'running') {
          return {
            ok: false,
            result: {
              ok: false,
              error: `验证工作流已在运行（run ${tree.verification.runId ?? '?'}）`,
            },
          }
        }

        const features = tree.nodes.filter((node) => node.kind === 'feature')
        if (features.length === 0) {
          return {
            ok: false,
            result: { ok: false, error: '设计树里没有 feature 节点，无从验证' },
          }
        }
        const carried = carriedFeatures(tree)

        // Structural problems are free to find and would waste one model call
        // per feature. Refuse before starting the workflow.
        const issues = structuralIssues(tree)
        if (issues.length > 0) {
          const failed: DesignTree = {
            ...tree,
            verification: {
              status: 'failed',
              at: now(),
              revision: tree.revision,
              checked: 0,
              issues,
              // Keep the per-feature records: after the structure is fixed, an
              // unchanged feature does not need a second model call.
              ...(Object.keys(carried).length > 0 ? { features: carried } : {}),
            },
          }
          await writeDesignTree(workspaceRoot, failed)
          onChange?.(failed, sessionId)
          return {
            ok: false,
            result: {
              ok: false,
              error: `结构检查未通过（${issues.length} 项），验证工作流未启动`,
              issues,
              tree: failed,
            },
          }
        }

        // Incremental: re-check only features whose subtree changed or that
        // failed last time. `full` is the escape hatch for code changes that
        // never touched the tree.
        const dirty = dirtyFeatures(tree, features, carried, options)

        if (dirty.length === 0) {
          const passed: DesignTree = {
            ...tree,
            verification: {
              status: 'passed',
              at: now(),
              revision: tree.revision,
              checked: features.length,
              issues: [],
              features: carried,
              scope: [],
            },
          }
          await writeDesignTree(workspaceRoot, passed)
          onChange?.(passed, sessionId)
          return { ok: true, kind: 'passed', result: { ok: true, tree: passed } }
        }

        if (!verifier) {
          return {
            ok: false,
            result: {
              ok: false,
              error: 'workflow 模块未开启，无法启动完整性验证；在 /modules 打开 workflow 后重试',
            },
          }
        }

        const start = await verifier.start(tree, sessionKey(sessionId), {
          features: dirty,
          carried,
        })
        if (!start.ok) return { ok: false, result: { ok: false, error: start.error } }

        const running: DesignTree = {
          ...tree,
          verification: {
            status: 'running',
            at: now(),
            revision: tree.revision,
            runId: start.runId,
            checked: 0,
            issues: [],
            // Written up front so a process restart keeps the last verdicts for
            // the features this run is not re-checking.
            features: carried,
            scope: dirty.map((feature) => feature.id),
          },
        }
        // Register before writing: a concurrent `read` (panel GET, turn start)
        // that sees `running` must not mistake this live run for an orphan and
        // hand the tree back as `failed` — the lock depends on it.
        activeVerifications.add(start.runId)
        try {
          await writeDesignTree(workspaceRoot, running)
        } catch (err) {
          activeVerifications.delete(start.runId)
          throw err
        }
        onChange?.(running, sessionId)
        return {
          ok: true,
          kind: 'running',
          revision: tree.revision,
          runId: start.runId,
          scope: dirty.map((feature) => feature.id),
          running: start.result,
        }
      }).then(async (prepared): Promise<DesignServiceResult> => {
        if (!prepared.ok) return prepared.result
        if (prepared.kind === 'passed') return prepared.result
        let outcome: DesignVerifierOutcome
        try {
          outcome = await prepared.running
        } catch (err) {
          outcome = {
            ok: false,
            checked: 0,
            issues: [],
            error: err instanceof Error ? err.message : String(err),
          }
        }
        try {
          return await serialized(sessionId, async (): Promise<DesignServiceResult> => {
            const tree = await read(sessionId)
            if (!tree) return { ok: false, error: '设计树在验证期间被删除' }
            const current = tree.nodes.filter((node) => node.kind === 'feature')
            const merged = mergeOutcomeFeatures(
              tree,
              current,
              outcome,
              carriedFeatures(tree),
              now(),
            )
            const perFeature = current.flatMap((feature) => merged[feature.id]?.issues ?? [])
            const issues = perFeature.length > 0 ? perFeature : outcome.issues
            const passed =
              outcome.ok &&
              issues.length === 0 &&
              current.length > 0 &&
              current.every((feature) => merged[feature.id]?.ok === true)
            const finished: DesignTree = {
              ...tree,
              verification: {
                status: passed ? 'passed' : 'failed',
                at: now(),
                revision: prepared.revision,
                ...(tree.verification?.runId ? { runId: tree.verification.runId } : {}),
                checked: passed ? current.length : outcome.checked,
                issues,
                features: merged,
                scope: prepared.scope,
              },
            }
            await writeDesignTree(workspaceRoot, finished)
            onChange?.(finished, sessionId)
            return {
              ok: passed,
              tree: finished,
              ...(passed
                ? {}
                : {
                    error:
                      outcome.error ??
                      `完整性验证未通过（${issues.length} 项）；按 issues 补实现或补描述后重新 verify`,
                  }),
              ...(issues.length > 0 ? { issues } : {}),
            }
          })
        } finally {
          activeVerifications.delete(prepared.runId)
        }
      })
    },

    startExecution(input, sessionId) {
      const started = serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await read(sessionId)
        if (!tree || tree.status === 'cleared') {
          return { ok: false, error: '本会话还没有设计树' }
        }
        if (tree.status !== 'active') {
          return { ok: false, error: '设计树已结束；先 close status="active" 重开' }
        }
        const runPort = runProvider?.()
        if (!runPort) {
          return {
            ok: false,
            error: 'workflow 模块未开启，无法启动并行实现；在 /modules 打开 workflow 后重试',
          }
        }
        if (tree.verification?.status === 'running') {
          return { ok: false, error: '完整性验证正在运行；等它结束再并行实现' }
        }
        const key = sessionKey(sessionId)
        if (liveRuns.has(key)) {
          return { ok: false, error: '并行实现已在运行；先停止或等它结束' }
        }
        const plan = buildExecutionPlan(tree)
        if (!plan.ok) return { ok: false, error: plan.error }

        const maxConcurrent = normalizeMaxConcurrent(input.maxConcurrent)
        let built: ReturnType<typeof buildDesignDag>
        try {
          built = buildDesignDag({
            tree,
            entries: plan.entries,
            satisfied: plan.satisfied,
            maxConcurrent,
            ...(input.testCommand ? { testCommand: input.testCommand } : {}),
          })
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }
        }

        // The fixed template owns scheduling; this service only supplies the
        // design-specific units as fills. `notify: 'none'` keeps the run out of
        // the conversation's wake path — it belongs to the task panel.
        let run: DesignRunSummary
        try {
          run = await runPort.startFromTemplate(DESIGN_RUN_TEMPLATE_ID, {
            sessionId: key,
            label: built.label,
            fills: built.fills,
            resources: { notify: 'none' },
          })
        } catch (err) {
          return {
            ok: false,
            error: `并行实现工作流启动失败：${err instanceof Error ? err.message : String(err)}`,
          }
        }

        const execution: DesignExecution = {
          id: randomUUID(),
          workflowRunId: run.id,
          status: 'running',
          phase: 'implementing',
          startedAt: now(),
          maxConcurrent,
          entries: plan.entries,
        }
        const unitIds = new Set(plan.entries.map((entry) => entry.nodeId))
        const nodes = tree.nodes.map((node) =>
          unitIds.has(node.id) ? { ...node, status: 'pending' as const, updatedAt: now() } : node,
        )
        const startedTree: DesignTree = {
          ...tree,
          nodes,
          execution,
          revision: tree.revision + 1,
          updatedAt: now(),
        }
        // Parallel implementation has no single current branch.
        delete startedTree.currentNodeId
        // Registered before the write: `read` is not behind the per-session
        // queue, and a snapshot arriving between the write and registration
        // would otherwise report this live run as interrupted.
        activeExecutions.add(execution.id)
        try {
          await writeDesignTree(workspaceRoot, startedTree)
        } catch (err) {
          // The run has already started; leaving it alive without a tree
          // snapshot would keep burning child turns with no visible owner.
          activeExecutions.delete(execution.id)
          runPort.cancel(run.id)
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }
        }
        onChange?.(startedTree, sessionId)

        const unsubscribe = runPort.watch(run.id, (snapshot) => {
          void applyRunSnapshot(execution.id, snapshot, sessionId).catch(() => undefined)
        })
        const promise = runPort
          .wait(run.id)
          .then((snapshot) => applyRunSnapshot(execution.id, snapshot, sessionId))
          .catch(async (err: unknown) => {
            // A write/disk error, not a node verdict: keep the progress that
            // made it to disk and only flip the run's status.
            try {
              await serialized(sessionId, async () => {
                const current = await read(sessionId)
                if (!current?.execution || current.execution.id !== execution.id) return
                const failed: DesignExecution = {
                  ...current.execution,
                  status: 'failed',
                  phase: undefined,
                  endedAt: now(),
                  error: err instanceof Error ? err.message : String(err),
                }
                await writeExecution(current, failed, sessionId)
              })
            } catch {
              // Nothing else to do: the run is gone either way.
            }
          })
          .finally(() => {
            activeExecutions.delete(execution.id)
            unsubscribe()
            if (liveRuns.get(key)?.id === execution.id) liveRuns.delete(key)
          })
        liveRuns.set(key, { id: execution.id, runId: run.id, promise })
        return { ok: true, tree: startedTree }
      })
      if (!input.wait) return started
      // Waiting happens OUTSIDE the per-session queue: the run itself writes
      // through that queue, so awaiting it inside would deadlock.
      return started.then(async (result): Promise<DesignServiceResult> => {
        if (!result.ok) return result
        const live = liveRuns.get(sessionKey(sessionId))
        if (live) await live.promise
        const tree = await read(sessionId)
        const execution = tree?.execution
        if (!tree || !execution) {
          return { ok: false, error: '设计树在运行期间被删除' }
        }
        return execution.status === 'passed'
          ? { ok: true, tree }
          : {
              ok: false,
              error: execution.error ?? `并行实现未通过（${execution.status}）`,
              tree,
            }
      })
    },

    cancelExecution(sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const key = sessionKey(sessionId)
        const live = liveRuns.get(key)
        if (!live) return { ok: false, error: '当前没有正在运行的并行实现' }
        // The registry aborts the run; the watcher writes the cancelled
        // snapshot. Returning the current tree keeps this call non-blocking.
        runProvider?.()?.cancel(live.runId)
        const tree = await read(sessionId)
        return { ok: true, ...(tree ? { tree } : {}) }
      })
    },

    close(status, sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await read(sessionId)
        if (!tree || tree.status === 'cleared') return { ok: false, error: '本会话还没有设计树' }
        if (tree.execution?.status === 'running') {
          return { ok: false, error: '并行实现运行中；停止或等它结束后再 close' }
        }
        if (tree.verification?.status === 'running') {
          return { ok: false, error: '完整性验证运行中；等它结束后再 close' }
        }
        if (status === 'done') {
          const blocked = closeGate(tree)
          if (blocked) return { ok: false, error: blocked }
        }
        const next: DesignTree = { ...tree, status }
        return commit(next, sessionId)
      })
    },

    clear(sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await read(sessionId)
        if (!tree) return { ok: true, tree: null }
        if (tree.execution?.status === 'running') {
          return { ok: false, error: '并行实现运行中；先停止再清除设计树' }
        }
        if (tree.verification?.status === 'running') {
          return { ok: false, error: '完整性验证运行中；等它结束后再清除设计树' }
        }
        const cleared: DesignTree = { ...tree, status: 'cleared' }
        await writeDesignTree(workspaceRoot, cleared)
        onChange?.(null, sessionId)
        return { ok: true, tree: null }
      })
    },
  }
}

/** Compact summary the model gets back from most mutating tools. */
export function summaryForModel(tree: DesignTree | null): Record<string, unknown> {
  if (!tree) return { tree: null }
  const current = tree.currentNodeId
    ? pathOf(tree, tree.currentNodeId)
        .map((node) => node.title)
        .join(' / ')
    : null
  const inProgress = tree.nodes.find((node) => node.status === 'in_progress')
  const awaiting = tree.nodes.filter((node) => node.status === 'awaiting_confirmation')
  const next = nextNode(tree)
  return {
    tree: {
      id: tree.id,
      title: tree.title,
      status: tree.status,
      revision: tree.revision,
      progress: {
        total: tree.nodes.length,
        done: tree.nodes.filter((node) => node.status === 'done').length,
        awaiting: awaiting.length,
      },
      currentBranch: current,
      inProgress: inProgress ? { id: inProgress.id, title: inProgress.title } : null,
      awaitingConfirmation: awaiting.map((node) => ({ id: node.id, title: node.title })),
      nextUp: next ? { id: next.id, title: next.title, kind: next.kind } : null,
      verification: verificationForModel(tree.verification),
      hint: '整棵树在桌面右侧副栏的「设计树」页签里，不要贴进聊天。一次只推进一个分支：start_node → 实现 → complete_node → 自检后 confirm_node。收尾前必须 verify。',
    },
  }
}
