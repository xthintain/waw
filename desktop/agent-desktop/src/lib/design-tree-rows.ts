/**
 * Tree shape helpers shared by the pane and its detail view.
 *
 * Presentation order lives in `design-tree-text.ts`; these two answer the
 * questions the detail view asks — who are a node's children, and what is its
 * path from the root.
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'

export function designChildren(tree: DesignTree, parentId: string | null): DesignNode[] {
  return tree.nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.order - b.order)
}

/** Root → node, for the detail view's ancestor line. Cycle-safe. */
export function designNodePath(tree: DesignTree, nodeId: string | null | undefined): DesignNode[] {
  if (!nodeId) return []
  const path: DesignNode[] = []
  let current = tree.nodes.find((node) => node.id === nodeId)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    const parentId = current.parentId
    current = parentId ? tree.nodes.find((node) => node.id === parentId) : undefined
  }
  return path
}
