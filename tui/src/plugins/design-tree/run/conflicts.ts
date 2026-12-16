/**
 * 并行实现的落点冲突预检（纯函数）。
 *
 * 每个执行单元的 tag `## 架构` 解析出落点路径；两个彼此没有依赖关系（双向
 * 传递闭包都不可达）的单元声明同一路径时，它们会在同一工作区并发写同一处。
 * 运行不因此被拒绝：按已有依赖的拓扑序把后者隐式排在前面节点之后，并在
 * execution 快照里列出冲突与串行化决定。树上用户声明的 dependsOn 不改。
 */
import type { DesignExecutionConflict, DesignExecutionEntry, DesignTree } from '@waw/shared-types'
import { archLandingPoints } from '../tag-rules.js'

export function planLandingConflicts(
  tree: DesignTree,
  entries: readonly DesignExecutionEntry[],
): DesignExecutionConflict[] {
  if (entries.length < 2) return []
  const byId = new Map(tree.nodes.map((node) => [node.id, node]))
  const unitIds = new Set(entries.map((entry) => entry.nodeId))
  const pathsOf = new Map<string, Set<string>>()
  for (const entry of entries) {
    const node = byId.get(entry.nodeId)
    pathsOf.set(entry.nodeId, new Set(node ? archLandingPoints(node.tag) : []))
  }

  const depsByNode = new Map<string, string[]>()
  for (const node of tree.nodes) depsByNode.set(node.id, node.dependsOn ?? [])
  const related = (a: string, b: string): boolean =>
    reachable(depsByNode, a, b) || reachable(depsByNode, b, a)

  const order = topoUnitOrder(entries, unitIds)
  const position = new Map(order.map((id, index) => [id, index]))
  const conflicts: DesignExecutionConflict[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const left = entries[i]!
    const leftPaths = pathsOf.get(left.nodeId)!
    if (leftPaths.size === 0) continue
    for (let j = i + 1; j < entries.length; j += 1) {
      const right = entries[j]!
      const rightPaths = pathsOf.get(right.nodeId)!
      if (rightPaths.size === 0) continue
      const shared = [...leftPaths].filter((path) => rightPaths.has(path)).sort()
      if (shared.length === 0) continue
      if (related(left.nodeId, right.nodeId)) continue
      const leftPos = position.get(left.nodeId) ?? i
      const rightPos = position.get(right.nodeId) ?? j
      const first = leftPos <= rightPos ? left.nodeId : right.nodeId
      const second = first === left.nodeId ? right.nodeId : left.nodeId
      conflicts.push({
        nodeIds: [first, second],
        paths: shared,
        serialized: { nodeId: second, dependsOn: first },
      })
    }
  }
  return conflicts
}

function reachable(
  deps: ReadonlyMap<string, readonly string[]>,
  from: string,
  target: string,
): boolean {
  const seen = new Set<string>()
  const stack = [...(deps.get(from) ?? [])]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (id === target) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const next of deps.get(id) ?? []) stack.push(next)
  }
  return false
}

function topoUnitOrder(
  entries: readonly DesignExecutionEntry[],
  unitIds: ReadonlySet<string>,
): string[] {
  const indexOf = new Map(entries.map((entry, index) => [entry.nodeId, index]))
  const dependents = new Map<string, string[]>()
  const inDegree = new Map<string, number>()
  for (const entry of entries) {
    const deps = entry.dependsOn.filter((dep) => unitIds.has(dep))
    inDegree.set(entry.nodeId, deps.length)
    for (const dep of deps) {
      const list = dependents.get(dep) ?? []
      list.push(entry.nodeId)
      dependents.set(dep, list)
    }
  }
  const ready = entries
    .filter((entry) => (inDegree.get(entry.nodeId) ?? 0) === 0)
    .map((entry) => entry.nodeId)
  const out: string[] = []
  while (ready.length > 0) {
    ready.sort((a, b) => (indexOf.get(a) ?? 0) - (indexOf.get(b) ?? 0))
    const id = ready.shift()!
    out.push(id)
    for (const next of dependents.get(id) ?? []) {
      const left = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, left)
      if (left === 0) ready.push(next)
    }
  }
  if (out.length < entries.length) {
    const placed = new Set(out)
    for (const entry of entries) {
      if (!placed.has(entry.nodeId)) out.push(entry.nodeId)
    }
  }
  return out
}

/** Unit ids a node waits on only because of landing conflicts (not tree dependsOn). */
export function implicitConflictDependsOn(
  conflicts: readonly DesignExecutionConflict[],
): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const conflict of conflicts) {
    const { nodeId, dependsOn } = conflict.serialized
    const list = out.get(nodeId) ?? []
    if (!list.includes(dependsOn)) list.push(dependsOn)
    out.set(nodeId, list)
  }
  return out
}
