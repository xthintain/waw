/**
 * 副栏运行条的纯展示逻辑。
 *
 * 状态机与阻塞语义在 TUI 的 design-tree 模块里；这里只把 `DesignExecution`
 * 翻成一行文案与按钮状态，方便单测，也让运行条不会和树的字形规则分叉。
 */
import type { DesignExecution, DesignNode, DesignTree } from '@waw/shared-types'

export type RunControlMode = 'start' | 'rerun' | 'stop' | 'none'

export interface ExecutionCounts {
  implemented: number
  failed: number
  blocked: number
  running: number
  waiting: number
  total: number
}

export function executionCounts(execution: DesignExecution): ExecutionCounts {
  const count = (state: DesignExecution['entries'][number]['state']): number =>
    execution.entries.filter((entry) => entry.state === state).length
  const waiting = execution.entries.filter(
    (entry) => entry.state === 'waiting' || entry.state === 'ready',
  ).length
  return {
    implemented: count('implemented'),
    failed: count('failed'),
    blocked: count('blocked'),
    running: count('running'),
    waiting,
    total: execution.entries.length,
  }
}

/**
 * Executable leaf: a capability/description with no children. Mirrors the TUI
 * rule (`tui/src/plugins/design-tree/leaf.ts`, covered by the same cases in
 * both test suites); a grouping parent is not dispatched by a run.
 */
export function isExecutableLeaf(tree: DesignTree, node: DesignNode): boolean {
  if (node.kind !== 'capability' && node.kind !== 'description') return false
  return !tree.nodes.some((row) => row.parentId === node.id)
}

/** Leaves a run can still implement. */
export function runnableLeaves(tree: DesignTree): DesignNode[] {
  return tree.nodes.filter(
    (node) =>
      isExecutableLeaf(tree, node) &&
      (node.status === 'pending' || node.status === 'blocked' || node.status === 'in_progress'),
  )
}

export function controlFor(tree: DesignTree | null): RunControlMode {
  if (!tree) return 'none'
  if (tree.execution?.status === 'running') return 'stop'
  if (tree.status !== 'active') return 'none'
  if (runnableLeaves(tree).length > 0) return 'start'
  // Everything is implemented (awaiting/done): a run now only re-integrates
  // and re-tests.
  const implemented = tree.nodes.some(
    (node) =>
      isExecutableLeaf(tree, node) &&
      (node.status === 'awaiting_confirmation' || node.status === 'done'),
  )
  return implemented ? 'rerun' : 'none'
}

export function controlLabel(mode: RunControlMode): string {
  switch (mode) {
    case 'start':
      return '并行实现'
    case 'rerun':
      return '重新运行'
    case 'stop':
      return '停止'
    default:
      return ''
  }
}

export function executionLabel(execution: DesignExecution): string {
  const counts = executionCounts(execution)
  if (execution.status === 'cancelled') return '已停止'
  if (execution.status === 'interrupted') return '已中断'
  if (execution.status === 'running') {
    if (execution.phase === 'integrating') return '集成中'
    if (execution.phase === 'testing') return '测试中'
    const blocked = counts.blocked > 0 ? ` · 阻塞 ${counts.blocked}` : ''
    return `实现 ${counts.implemented}/${counts.total}${blocked}`
  }
  if (execution.status === 'passed') return '测试通过'
  const lost = counts.failed + counts.blocked
  return lost > 0 ? `失败 · ${lost} 个节点` : '测试未通过'
}

/** Tooltip: the reason a run stopped, or the test summary when it passed. */
export function executionDetail(execution: DesignExecution): string {
  const parts = [
    execution.error ?? '',
    execution.test?.command ? `测试：${execution.test.command}` : '',
    execution.test?.summary ?? '',
  ].filter(Boolean)
  return parts.join('\n')
}
