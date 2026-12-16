/**
 * 执行树的图辅助：查找、子树、路径与依赖成环检查。只依赖 shared-types 类型，
 * 不做 I/O；`tree.ts` 与 `tree-gates.ts` 共用。
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'

export function nodeById(tree: DesignTree, nodeId: string): DesignNode | undefined {
  return tree.nodes.find((node) => node.id === nodeId)
}

/** Siblings in display order. */
export function childrenOf(tree: DesignTree, parentId: string | null): DesignNode[] {
  return tree.nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.order - b.order)
}

/** The node and everything beneath it, depth-first in display order. */
export function subtreeOf(tree: DesignTree, nodeId: string): DesignNode[] {
  const out: DesignNode[] = []
  const visit = (id: string) => {
    const node = nodeById(tree, id)
    if (!node) return
    out.push(node)
    for (const child of childrenOf(tree, id)) visit(child.id)
  }
  visit(nodeId)
  return out
}

/** Root → node, inclusive. Empty when the id is unknown. */
export function pathOf(tree: DesignTree, nodeId: string | null | undefined): DesignNode[] {
  if (!nodeId) return []
  const path: DesignNode[] = []
  let current = nodeById(tree, nodeId)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parentId ? nodeById(tree, current.parentId) : undefined
  }
  return path
}

export function depthOf(tree: DesignTree, nodeId: string): number {
  return Math.max(0, pathOf(tree, nodeId).length - 1)
}

/** Trimmed, de-duplicated dependency ids in authored order. */
export function normalizeDependsOn(ids: readonly string[] | undefined): string[] {
  const out: string[] = []
  for (const raw of ids ?? []) {
    const id = raw.trim()
    if (!id || out.includes(id)) continue
    out.push(id)
  }
  return out
}

/**
 * A cycle in the dependency graph, as the path that closes it.
 *
 * `override` lets `addNode` check the graph the new node is about to join,
 * before it exists in `tree.nodes`.
 */
export function findDependencyCycle(
  nodes: DesignNode[],
  override?: { nodeId: string; dependsOn: string[] },
): string[] | null {
  const deps = new Map<string, string[]>()
  for (const node of nodes) deps.set(node.id, node.dependsOn ?? [])
  if (override) deps.set(override.nodeId, override.dependsOn)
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
      if (!deps.has(dep)) continue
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

export function dependsOnError(
  nodes: DesignNode[],
  nodeId: string,
  dependsOn: readonly string[],
): string | null {
  for (const dep of dependsOn) {
    if (dep === nodeId) return '节点不能依赖自己'
    if (!nodes.some((node) => node.id === dep)) return `依赖的节点不存在：${dep}`
  }
  const cycle = findDependencyCycle(nodes, { nodeId, dependsOn: [...dependsOn] })
  return cycle ? `依赖成环：${cycle.join(' → ')}` : null
}
