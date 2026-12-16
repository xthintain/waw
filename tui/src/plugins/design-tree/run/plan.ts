/**
 * 把执行树折成一次并行实现运行的计划（纯函数）。
 *
 * 执行单元只是 `capability` / `description` 叶子：`feature` / `module` 是设计
 * 分组，由集成 agent 与完整性验证收尾。`awaiting_confirmation` 的叶子不派
 * agent（已经实现过，等确认），但它的实现结果可以解锁下游、也可以参与
 * 只跑集成与测试的重跑。
 *
 * 计划在启动时快照每个单元的 `dependsOn`：运行期间树被禁止修改，但模型确认
 * 节点仍会发生——快照让一次运行的判定不随确认动作漂移。
 */
import type { DesignExecutionEntry, DesignNode, DesignTree } from '@waw/shared-types'
import { isExecutableLeaf } from '../leaf.js'

/** Statuses that satisfy a dependency without this run doing anything. */
const SATISFIED_STATUSES = new Set(['done', 'skipped', 'awaiting_confirmation'])

/** Executable unit = a leaf capability/description (same rule as tree.ts). */
export function isExecutableNode(tree: DesignTree, node: DesignNode): boolean {
  return isExecutableLeaf(tree, node)
}

/**
 * Leaves this run owns. `awaiting_confirmation` / `done` / `skipped` are left
 * out: they were implemented before, and re-running them would throw away the
 * user's queue for no reason.
 */
export function executionUnits(tree: DesignTree): DesignNode[] {
  return tree.nodes.filter(
    (node) =>
      isExecutableNode(tree, node) &&
      (node.status === 'pending' || node.status === 'blocked' || node.status === 'in_progress'),
  )
}

export type ExecutionPlan =
  | {
      ok: true
      entries: DesignExecutionEntry[]
      /** Dependency ids already satisfied before this run started. */
      satisfied: string[]
      /** True when every executable leaf was already implemented. */
      integrationOnly: boolean
    }
  | { ok: false; error: string }

/**
 * Validate the dependency graph among the units and snapshot it.
 *
 * Refusing here is deliberate: a run that dispatches half its nodes and then
 * discovers an unsatisfiable dependency spends model calls before telling the
 * user the tree is wrong.
 */
export function buildExecutionPlan(tree: DesignTree): ExecutionPlan {
  const units = executionUnits(tree)
  const implementedBefore = tree.nodes.filter(
    (node) =>
      isExecutableNode(tree, node) &&
      (node.status === 'awaiting_confirmation' || node.status === 'done'),
  )
  if (units.length === 0 && implementedBefore.length === 0) {
    return { ok: false, error: '执行树里没有可执行的 capability/description 节点' }
  }

  const byId = new Map(tree.nodes.map((node) => [node.id, node]))
  const unitIds = new Set(units.map((node) => node.id))
  const satisfied = new Set<string>()
  for (const node of tree.nodes) {
    if (SATISFIED_STATUSES.has(node.status)) satisfied.add(node.id)
  }

  const problems: string[] = []
  for (const unit of units) {
    for (const dep of unit.dependsOn ?? []) {
      if (dep === unit.id) {
        problems.push(`「${unit.title}」依赖自己`)
        continue
      }
      const target = byId.get(dep)
      if (!target) {
        problems.push(`「${unit.title}」依赖的节点不存在：${dep}`)
        continue
      }
      if (!satisfied.has(dep) && !unitIds.has(dep)) {
        problems.push(
          `「${unit.title}」依赖「${target.title}」，但它不是可执行叶子（${target.kind}/${target.status}），本次运行永远不会完成它`,
        )
      }
    }
  }
  if (problems.length > 0) {
    return { ok: false, error: `依赖无法满足：${problems.join('；')}` }
  }

  // Edges that matter for cycles are unit → unit: an edge into a satisfied node
  // can never come back to a unit, so it cannot close a cycle.
  const cycle = findUnitCycle(units)
  if (cycle) {
    return {
      ok: false,
      error: `依赖成环：${cycle.map((id) => byId.get(id)?.title ?? id).join(' → ')}`,
    }
  }

  const entries: DesignExecutionEntry[] = units.map((node) => ({
    nodeId: node.id,
    state: 'waiting',
    dependsOn: [...(node.dependsOn ?? [])],
    attempts: 0,
  }))
  return {
    ok: true,
    entries,
    satisfied: [...satisfied],
    integrationOnly: units.length === 0,
  }
}

function findUnitCycle(units: DesignNode[]): string[] | null {
  const unitIds = new Set(units.map((node) => node.id))
  const deps = new Map(
    units.map((node) => [node.id, (node.dependsOn ?? []).filter((id) => unitIds.has(id))]),
  )
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const visit = (id: string): string[] | null => {
    const seen = state.get(id)
    if (seen === 'done') return null
    if (seen === 'visiting') {
      const start = stack.indexOf(id)
      return [...stack.slice(start >= 0 ? start : 0), id]
    }
    state.set(id, 'visiting')
    stack.push(id)
    for (const dep of deps.get(id) ?? []) {
      const found = visit(dep)
      if (found) return found
    }
    stack.pop()
    state.set(id, 'done')
    return null
  }
  for (const id of deps.keys()) {
    const found = visit(id)
    if (found) return found
  }
  return null
}
