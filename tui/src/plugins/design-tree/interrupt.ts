/**
 * 进程重启 / 对话停止后，把磁盘上残留的 running 验证与并行实现归一化。
 *
 * 验证与执行的句柄都只在内存里；读回 `running` 但本进程并不在驱动的运行
 * 已经死亡。这里顺带把该次运行中仍为 `in_progress` 的节点回退到 `pending`
 * （中断不是失败也不是依赖阻塞：退回 pending 才能被 nextNode 选中、被
 * start_node 手动继续、被下一次 run 幂等重派；blocked 会被 nextNode 跳过）。
 */
import type { DesignExecution, DesignNode, DesignTree } from '@waw/shared-types'

export interface NormalizedTree {
  tree: DesignTree
  changed: boolean
}

export function normalizeInterruptedTree(
  tree: DesignTree,
  options: {
    activeVerifications: ReadonlySet<string>
    activeExecutions: ReadonlySet<string>
    at: string
  },
): NormalizedTree {
  let current = tree
  let changed = false

  const verification = current.verification
  if (
    verification?.status === 'running' &&
    !(verification.runId && options.activeVerifications.has(verification.runId))
  ) {
    changed = true
    current = {
      ...current,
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

  const execution = current.execution
  if (execution?.status === 'running' && !options.activeExecutions.has(execution.id)) {
    changed = true
    current = normalizeInterruptedExecution(current, execution, options.at)
  }

  return { tree: current, changed }
}

function normalizeInterruptedExecution(
  tree: DesignTree,
  execution: DesignExecution,
  at: string,
): DesignTree {
  const interrupted = new Set(
    execution.entries
      .filter((entry) => entry.state === 'running' || entry.state === 'ready')
      .map((entry) => entry.nodeId),
  )
  const nodes = tree.nodes.map((node) => nodeStatusAfterInterrupt(node, execution, interrupted, at))
  return {
    ...tree,
    nodes,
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

function nodeStatusAfterInterrupt(
  node: DesignNode,
  execution: DesignExecution,
  interrupted: ReadonlySet<string>,
  at: string,
): DesignNode {
  if (node.status === 'done' || node.status === 'skipped') return node
  const entry = execution.entries.find((row) => row.nodeId === node.id)
  if (!entry) return node
  if (entry.state === 'implemented') {
    if (node.status === 'awaiting_confirmation') return node
    return withStatus(node, 'awaiting_confirmation', entry.note, at)
  }
  if (interrupted.has(node.id)) {
    return withStatus(node, 'pending', '运行被中断', at)
  }
  if (entry.state === 'failed' || entry.state === 'blocked') {
    return withStatus(node, 'blocked', entry.note ?? '运行被中断', at)
  }
  if (node.status === 'pending') return node
  return withStatus(node, 'pending', undefined, at)
}

function withStatus(
  node: DesignNode,
  status: DesignNode['status'],
  note: string | undefined,
  at: string,
): DesignNode {
  if (node.status === status && node.note === note) return node
  const next: DesignNode = { ...node, status, updatedAt: at }
  if (note) next.note = note
  else delete next.note
  return next
}
