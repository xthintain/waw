/**
 * 执行树的读写门面：纯规则（tree.ts） + `.waw/design` 落盘 + 变更广播。
 *
 * 模型工具与桌面宿主路由（打回）都通过它改树，所以「保存后谁会收到
 * design_tree_updated」只有一个答案。验证也在这里串起来：结构检查、启动
 * 工作流、写 running、等结果、写 passed/failed —— 每一步都经过同一把每会话
 * 串行锁，避免「确认」和「验证落盘」互相覆盖。
 *
 * `revision` 只随节点变化 +1；验证结论写入不算变化（见 tree.ts）。
 */
import { randomUUID } from 'node:crypto'
import type { DesignIssue, DesignNode, DesignTree, DesignVerifiedFeature } from '@waw/shared-types'
import { sessionKey } from '../session-file.js'
import { atomicityWarningsForNode } from './atomicity.js'
import { collectCodeDigests } from './code-digest.js'
import { normalizeInterruptedTree } from './interrupt.js'
import type { DesignRunPort } from './run/ports.js'
import { readDesignTree, writeDesignTree } from './store.js'
import {
  addNode,
  closeGate,
  completeNode,
  confirmNodes,
  createDesignTree,
  deleteNode,
  moveNode,
  rejectNode,
  startNode,
  updateNode,
  type CascadedNode,
  type DesignMutation,
} from './tree.js'
import { createCancelVerification, createVerify } from './service-verify.js'
import { createExecutionActions } from './service-execution.js'
import { now, type DesignServiceContext, type LiveDesignRun } from './service-shared.js'

export { summaryForModel } from './summary.js'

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
  cancel?(runId: string): boolean | Promise<boolean>
}

export interface DesignServiceResult {
  ok: boolean
  tree?: DesignTree | null
  error?: string
  issues?: DesignIssue[]
  deleted?: number
  confirmed?: number
  cascaded?: CascadedNode[]
  /** Soft warnings (add/update) or explicit-override notes (run allow_non_atomic). */
  atomicityWarnings?: DesignIssue[]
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
  /** Explicitly dispatch non-atomic leaves (default false: refuse before starting). */
  allowNonAtomic?: boolean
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
  /** 取消正在运行的完整性验证，落盘为 cancelled/failed 并解除锁树。 */
  cancelVerification(sessionId?: string): Promise<DesignServiceResult>
  /** Parallel implementation of the executable leaves, with dependency blocking. */
  startExecution(input: StartDesignExecutionInput, sessionId?: string): Promise<DesignServiceResult>
  cancelExecution(sessionId?: string): Promise<DesignServiceResult>
  close(status: 'active' | 'done', sessionId?: string): Promise<DesignServiceResult>
  clear(sessionId?: string): Promise<DesignServiceResult>
}

export interface DesignServiceOptions {
  /**
   * Resolve the workspace root for a session. Tree files stay under
   * `workspaceRoot`; code digests and evidence existence checks use this root,
   * so a conversation bound to another project checks that project's files.
   */
  resolveRoot?: (sessionId?: string) => string
}

export function createDesignService(
  workspaceRoot: string,
  onChange?: DesignChange,
  verifier?: DesignVerifier,
  runProvider?: DesignRunProvider,
  options: DesignServiceOptions = {},
): DesignService {
  const resolveRoot = (sessionId?: string): string =>
    options.resolveRoot?.(sessionId) ?? workspaceRoot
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
  const liveRuns = new Map<string, LiveDesignRun>()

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

  /**
   * Read inside the per-session queue: normalize orphaned runs and persist the
   * normalized snapshot once (with a change event) so a dead run's interrupted
   * state does not have to be re-derived on every read.
   */
  const lockedRead = async (sessionId?: string): Promise<DesignTree | null> => {
    const stored = await readDesignTree(workspaceRoot, sessionId)
    if (!stored) return stored
    const normalized = normalizeInterruptedTree(stored, {
      activeVerifications,
      activeExecutions,
      at: now(),
    })
    if (normalized.changed) {
      await writeDesignTree(workspaceRoot, normalized.tree)
      onChange?.(normalized.tree, sessionId)
    }
    return normalized.tree
  }

  const read = (sessionId?: string): Promise<DesignTree | null> =>
    serialized(sessionId, () => lockedRead(sessionId))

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
    const snapshot = await lockedRead(sessionId)
    if (!snapshot || snapshot.status === 'cleared') {
      return { ok: false, error: '本会话还没有执行树；先用 cmd::design::open 建树' }
    }
    // The run snapshotted the plan; editing it mid-run would make node ids,
    // dependencies and tags disagree with what the agents are doing.
    if (!options.allowWhileRunning && snapshot.execution?.status === 'running') {
      return {
        ok: false,
        error: '并行实现运行中，不能改执行树；先 cmd::design::run action="cancel" 停止',
      }
    }
    // Verification reads the tree as a snapshot; an edit mid-run would make the
    // fingerprints (and therefore the verdict) describe a tree that no longer
    // exists. `read` has already turned dead runs into `failed`, so a status of
    // `running` here is a run this process is actually waiting on.
    if (snapshot.verification?.status === 'running') {
      return {
        ok: false,
        error: '完整性验证运行中，不能改执行树；等它结束后再改（验证本身是阻塞的）',
      }
    }
    const result = operation(snapshot)
    if (!result.ok) return { ok: false, error: result.error }
    const committed = await commit(result.tree, sessionId)
    return {
      ...committed,
      ...(result.deleted === undefined ? {} : { deleted: result.deleted }),
      ...(result.confirmed === undefined ? {} : { confirmed: result.confirmed }),
      ...(result.cascaded === undefined ? {} : { cascaded: result.cascaded }),
    }
  }

  const ctx: DesignServiceContext = {
    workspaceRoot,
    resolveRoot,
    ...(onChange ? { onChange } : {}),
    ...(verifier ? { verifier } : {}),
    ...(runProvider ? { runProvider } : {}),
    activeVerifications,
    activeExecutions,
    liveRuns,
    serialized,
    lockedRead,
    commit,
  }

  return {
    read,

    open(input, sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const title = input.title.trim()
        if (!title) return { ok: false, error: '执行树标题不能为空' }
        const existing = await lockedRead(sessionId)
        if (existing && existing.status !== 'cleared') {
          return {
            ok: false,
            error: `本会话已有执行树「${existing.title}」（${existing.status}，revision ${existing.revision}）；继续 add_node，或用 close status="done" 收尾后重开`,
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

    addNode: (input, sessionId) => {
      const nodeId = randomUUID()
      return serialized(sessionId, async () => {
        const result = await mutate(
          (tree) =>
            addNode(tree, {
              id: nodeId,
              parentId: input.parentId ?? null,
              kind: input.kind,
              title: input.title,
              tag: input.tag,
              ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
              at: now(),
            }),
          sessionId,
        )
        if (!result.ok || !result.tree) return result
        const warnings = atomicityWarningsForNode(result.tree, nodeId, [input.parentId ?? null])
        return { ...result, ...(warnings.length > 0 ? { atomicityWarnings: warnings } : {}) }
      })
    },

    updateNode: (input, sessionId) =>
      serialized(sessionId, async () => {
        const result = await mutate(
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
        )
        if (!result.ok || !result.tree) return result
        const node = result.tree.nodes.find((row) => row.id === input.nodeId)
        const warnings = atomicityWarningsForNode(result.tree, input.nodeId, [node?.parentId])
        return { ...result, ...(warnings.length > 0 ? { atomicityWarnings: warnings } : {}) }
      }),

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

    verify: createVerify(ctx),
    cancelVerification: createCancelVerification(ctx),

    ...createExecutionActions(ctx),

    close(status, sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await lockedRead(sessionId)
        if (!tree || tree.status === 'cleared') return { ok: false, error: '本会话还没有执行树' }
        if (tree.execution?.status === 'running') {
          return { ok: false, error: '并行实现运行中；停止或等它结束后再 close' }
        }
        if (tree.verification?.status === 'running') {
          return { ok: false, error: '完整性验证运行中；等它结束后再 close' }
        }
        if (status === 'done') {
          const { treeDigest } = await collectCodeDigests(resolveRoot(sessionId), tree)
          const blocked = closeGate(tree, { currentCodeDigest: treeDigest })
          if (blocked) return { ok: false, error: blocked }
        }
        const next: DesignTree = { ...tree, status }
        return commit(next, sessionId)
      })
    },

    clear(sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await lockedRead(sessionId)
        if (!tree) return { ok: true, tree: null }
        if (tree.execution?.status === 'running') {
          return { ok: false, error: '并行实现运行中；先停止再清除执行树' }
        }
        if (tree.verification?.status === 'running') {
          return { ok: false, error: '完整性验证运行中；等它结束后再清除执行树' }
        }
        const cleared: DesignTree = { ...tree, status: 'cleared' }
        await writeDesignTree(workspaceRoot, cleared)
        onChange?.(null, sessionId)
        return { ok: true, tree: null }
      })
    },
  }
}
