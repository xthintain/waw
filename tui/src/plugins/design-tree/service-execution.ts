/**
 * 并行实现编排：计划校验、启动 workflow run、写 execution 快照、把进度帧
 * 折叠回树（writeExecution / applyRunSnapshot），以及取消。
 */
import { randomUUID } from 'node:crypto'
import type {
  DesignExecution,
  DesignExecutionEntry,
  DesignNodeStatus,
  DesignTree,
} from '@waw/shared-types'
import { sessionKey } from '../session-file.js'
import { nonAtomicIssuesMessage, nonAtomicUnitIssues } from './atomicity.js'
import { buildDesignDag, normalizeMaxConcurrent } from './run/dag-spec.js'
import { planLandingConflicts } from './run/conflicts.js'
import { buildExecutionPlan } from './run/plan.js'
import { DESIGN_RUN_TEMPLATE_ID, type DesignRunSummary } from './run/ports.js'
import { applyRunToExecution } from './run/run-mapping.js'
import { writeDesignTree } from './store.js'
import { now, type DesignServiceContext } from './service-shared.js'
import type { DesignService, DesignServiceResult } from './service.js'

export function createExecutionActions(
  ctx: DesignServiceContext,
): Pick<DesignService, 'startExecution' | 'cancelExecution'> {
  const {
    workspaceRoot,
    onChange,
    runProvider,
    activeExecutions,
    liveRuns,
    serialized,
    lockedRead,
  } = ctx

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
      const tree = await lockedRead(sessionId)
      if (!tree || tree.status === 'cleared') return
      if (tree.execution?.id !== expectedId) return
      await writeExecution(tree, applyRunToExecution(tree.execution, run), sessionId)
    })
  }

  return {
    startExecution(input, sessionId) {
      const started = serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await lockedRead(sessionId)
        if (!tree || tree.status === 'cleared') {
          return { ok: false, error: '本会话还没有执行树' }
        }
        if (tree.status !== 'active') {
          return { ok: false, error: '执行树已结束；先 close status="active" 重开' }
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

        const nonAtomic = nonAtomicUnitIssues(
          tree,
          plan.entries.map((entry) => entry.nodeId),
        )
        if (nonAtomic.length > 0 && !input.allowNonAtomic) {
          return { ok: false, error: nonAtomicIssuesMessage(nonAtomic), issues: nonAtomic }
        }
        const conflicts = planLandingConflicts(tree, plan.entries)

        const maxConcurrent = normalizeMaxConcurrent(input.maxConcurrent)
        let built: ReturnType<typeof buildDesignDag>
        try {
          built = buildDesignDag({
            tree,
            entries: plan.entries,
            satisfied: plan.satisfied,
            maxConcurrent,
            ...(input.testCommand ? { testCommand: input.testCommand } : {}),
            ...(conflicts.length > 0 ? { conflicts } : {}),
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
          ...(conflicts.length > 0 ? { conflicts } : {}),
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
                const current = await lockedRead(sessionId)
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
        return {
          ok: true,
          tree: startedTree,
          ...(nonAtomic.length > 0 ? { atomicityWarnings: nonAtomic } : {}),
        }
      })
      if (!input.wait) return started
      // Waiting happens OUTSIDE the per-session queue: the run itself writes
      // through that queue, so awaiting it inside would deadlock.
      return started.then(async (result): Promise<DesignServiceResult> => {
        if (!result.ok) return result
        const warnings = result.atomicityWarnings
        const extra = warnings ? { atomicityWarnings: warnings } : {}
        const live = liveRuns.get(sessionKey(sessionId))
        if (live) await live.promise
        const tree = await lockedRead(sessionId)
        const execution = tree?.execution
        if (!tree || !execution) {
          return { ok: false, error: '执行树在运行期间被删除', ...extra }
        }
        return execution.status === 'passed'
          ? { ok: true, tree, ...extra }
          : {
              ok: false,
              error: execution.error ?? `并行实现未通过（${execution.status}）`,
              tree,
              ...extra,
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
        const tree = await lockedRead(sessionId)
        return { ok: true, ...(tree ? { tree } : {}) }
      })
    },
  }
}
