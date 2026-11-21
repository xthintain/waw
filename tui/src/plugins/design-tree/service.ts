/**
 * 设计树的读写门面：纯规则（tree.ts） + `.waw/design` 落盘 + 变更广播。
 *
 * 模型工具与桌面宿主路由（确认 / 打回）都通过它改树，所以「保存后谁会收到
 * design_tree_updated」只有一个答案。验证也在这里串起来：结构检查、启动
 * 工作流、写 running、等结果、写 passed/failed —— 每一步都经过同一把每会话
 * 串行锁，避免「确认」和「验证落盘」互相覆盖。
 *
 * `revision` 只随节点变化 +1；验证结论写入不算变化（见 tree.ts）。
 */
import { randomUUID } from 'node:crypto'
import type { DesignIssue, DesignTree } from '@waw/shared-types'
import { sessionKey } from '../session-file.js'
import { readDesignTree, writeDesignTree } from './store.js'
import {
  addNode,
  closeGate,
  completeNode,
  confirmNode,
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

/** 树变了：`tree === null` 表示被清除。 */
export type DesignChange = (tree: DesignTree | null, sessionId?: string) => void

export type DesignVerifierOutcome = {
  ok: boolean
  checked: number
  issues: DesignIssue[]
  error?: string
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
  start(tree: DesignTree, sessionId: string): Promise<DesignVerifierStart>
}

export interface DesignServiceResult {
  ok: boolean
  tree?: DesignTree | null
  error?: string
  issues?: DesignIssue[]
  deleted?: number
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
}

export interface UpdateDesignNodeInput {
  nodeId: string
  title?: string
  tag?: string
  kind?: 'module' | 'feature' | 'capability' | 'description'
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
  /** User-only (panel). */
  confirmNode(nodeId: string, sessionId?: string): Promise<DesignServiceResult>
  /** User-only (panel). */
  rejectNode(nodeId: string, note?: string, sessionId?: string): Promise<DesignServiceResult>
  verify(sessionId?: string): Promise<DesignServiceResult>
  close(status: 'active' | 'done', sessionId?: string): Promise<DesignServiceResult>
  clear(sessionId?: string): Promise<DesignServiceResult>
}

const now = () => new Date().toISOString()

export function createDesignService(
  workspaceRoot: string,
  onChange?: DesignChange,
  verifier?: DesignVerifier,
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

  const read = async (sessionId?: string): Promise<DesignTree | null> => {
    const tree = await readDesignTree(workspaceRoot, sessionId)
    const verification = tree?.verification
    if (!tree || verification?.status !== 'running') return tree
    if (verification.runId && activeVerifications.has(verification.runId)) return tree
    return {
      ...tree,
      verification: {
        status: 'failed',
        at: verification.at,
        revision: verification.revision,
        ...(verification.runId ? { runId: verification.runId } : {}),
        checked: verification.checked,
        issues: [
          {
            code: 'no_verdict',
            message: '上次完整性验证在运行中被中断（进程重启或对话停止），请重新 verify',
          },
        ],
      },
    }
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
  ): Promise<DesignServiceResult> => {
    const snapshot = await read(sessionId)
    if (!snapshot || snapshot.status === 'cleared') {
      return { ok: false, error: '本会话还没有设计树；先用 cmd::design::open 建树' }
    }
    const result = operation(snapshot)
    if (!result.ok) return { ok: false, error: result.error }
    const committed = await commit(result.tree, sessionId)
    return result.deleted === undefined ? committed : { ...committed, deleted: result.deleted }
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

    // Confirmation does not need the tree to be active: a finished design tree
    // may still have a node the model marked complete just before closing.
    confirmNode: (nodeId, sessionId) =>
      serialized(sessionId, () =>
        mutate((tree) => confirmNode(tree, { nodeId, at: now() }), sessionId),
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

    verify(sessionId) {
      type Prepared =
        | { ok: false; result: DesignServiceResult }
        | {
            ok: true
            revision: number
            runId: string
            running: Promise<DesignVerifierOutcome>
          }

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
        if (
          tree.verification?.status === 'running' &&
          tree.verification.revision === tree.revision
        ) {
          return {
            ok: false,
            result: {
              ok: false,
              error: `验证工作流已在运行（run ${tree.verification.runId ?? '?'}）`,
            },
          }
        }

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

        if (!verifier) {
          return {
            ok: false,
            result: {
              ok: false,
              error: 'workflow 模块未开启，无法启动完整性验证；在 /modules 打开 workflow 后重试',
            },
          }
        }

        const start = await verifier.start(tree, sessionKey(sessionId))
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
          },
        }
        await writeDesignTree(workspaceRoot, running)
        activeVerifications.add(start.runId)
        onChange?.(running, sessionId)
        return { ok: true, revision: tree.revision, runId: start.runId, running: start.result }
      }).then(async (prepared): Promise<DesignServiceResult> => {
        if (!prepared.ok) return prepared.result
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
            const issues =
              outcome.issues.length > 0
                ? outcome.issues
                : outcome.error
                  ? [{ code: 'no_verdict' as const, message: outcome.error }]
                  : []
            const finished: DesignTree = {
              ...tree,
              verification: {
                status: outcome.ok && issues.length === 0 ? 'passed' : 'failed',
                at: now(),
                revision: prepared.revision,
                ...(tree.verification?.runId ? { runId: tree.verification.runId } : {}),
                checked: outcome.checked,
                issues,
              },
            }
            await writeDesignTree(workspaceRoot, finished)
            onChange?.(finished, sessionId)
            const passed = finished.verification?.status === 'passed'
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

    close(status, sessionId) {
      return serialized(sessionId, async (): Promise<DesignServiceResult> => {
        const tree = await read(sessionId)
        if (!tree || tree.status === 'cleared') return { ok: false, error: '本会话还没有设计树' }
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
      verification: tree.verification ?? null,
      hint: '整棵树在桌面右侧副栏的「设计树」页签里，不要贴进聊天。一次只推进一个分支：start_node → 实现 → complete_node → 等用户在面板确认。收尾前必须 verify。',
    },
  }
}
