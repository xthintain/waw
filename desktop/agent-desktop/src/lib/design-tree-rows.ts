/**
 * Design-tree rows, and the branch focus that keeps a big tree readable.
 *
 * The tree has no depth or width limit. Past five levels, or six siblings under
 * one parent, showing everything turns the 300px column into a wall — so the
 * panel shows the current branch (the path to the current node plus that
 * node's subtree) and folds every other branch into one counted row. The tree
 * itself is never truncated: `visible: 'all'` returns every node.
 *
 * Pure, because the rule ("which branch is the work") is easy to get subtly
 * wrong and is the one thing a screenshot review cannot check.
 */
import type { DesignNode, DesignNodeKind, DesignNodeStatus, DesignTree } from '@waw/shared-types'

export const FOCUS_DEPTH = 5
export const FOCUS_WIDTH = 5

export interface DesignRow {
  id: string
  title: string
  kind: DesignNodeKind
  status: DesignNodeStatus
  tag: string
  /** 0 for a root. */
  depth: number
  hasChildren: boolean
  /** This row stands for `hiddenBranches` folded siblings, not a real node. */
  hiddenBranches?: number
  synthetic?: boolean
}

export interface DesignRowsOptions {
  /** `auto` focuses only when the tree exceeds the depth/width budget. */
  mode?: 'auto' | 'all'
  depth?: number
  width?: number
}

export interface DesignRowsResult {
  rows: DesignRow[]
  /** The list is a focused branch, not the whole tree. */
  focused: boolean
  /** Real nodes left out of `rows` (not counting their folding rows). */
  hidden: number
}

export function designChildren(tree: DesignTree, parentId: string | null): DesignNode[] {
  return tree.nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.order - b.order)
}

export function designDepth(tree: DesignTree, node: DesignNode): number {
  let depth = 0
  let current = node
  const seen = new Set<string>()
  while (current.parentId && !seen.has(current.id)) {
    seen.add(current.id)
    const parent = tree.nodes.find((row) => row.id === current.parentId)
    if (!parent) break
    current = parent
    depth += 1
  }
  return depth
}

/** Root → node, for the band's ancestor line. Cycle-safe. */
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

/** First pending leaf, else the first leaf depth-first — what to focus when the tree has no current node. */
function firstBranchTip(tree: DesignTree): DesignNode | undefined {
  const walk = (parentId: string | null): DesignNode | undefined => {
    for (const node of designChildren(tree, parentId)) {
      if (node.status === 'skipped') continue
      const child = walk(node.id)
      if (child) return child
      if (node.status === 'pending') return node
    }
    return undefined
  }
  return walk(null)
}

function exceedsBudget(tree: DesignTree, depthBudget: number, widthBudget: number): boolean {
  return tree.nodes.some(
    (node) =>
      designDepth(tree, node) > depthBudget || designChildren(tree, node.id).length > widthBudget,
  )
}

/**
 * Rows in display order. Synthetic `hiddenBranches` rows appear where folded
 * siblings would have been, so the reader can see that something is there.
 */
export function designTreeRows(
  tree: DesignTree,
  options: DesignRowsOptions = {},
): DesignRowsResult {
  const depthBudget = options.depth ?? FOCUS_DEPTH
  const widthBudget = options.width ?? FOCUS_WIDTH
  const mode = options.mode ?? 'auto'

  const all = (): DesignRow[] => {
    const rows: DesignRow[] = []
    const visit = (parentId: string | null, depth: number) => {
      for (const node of designChildren(tree, parentId)) {
        rows.push({
          id: node.id,
          title: node.title,
          kind: node.kind,
          status: node.status,
          tag: node.tag,
          depth,
          hasChildren: designChildren(tree, node.id).length > 0,
        })
        visit(node.id, depth + 1)
      }
    }
    visit(null, 0)
    return rows
  }

  if (mode === 'all' || !exceedsBudget(tree, depthBudget, widthBudget)) {
    return { rows: all(), focused: false, hidden: 0 }
  }

  const anchor = tree.currentNodeId ? designNodePath(tree, tree.currentNodeId) : []
  const fallbackTip = firstBranchTip(tree) ?? designChildren(tree, null)[0]
  const focusPath =
    anchor.length > 0 ? anchor : fallbackTip ? designNodePath(tree, fallbackTip.id) : []
  const tip = focusPath[focusPath.length - 1]
  const visible = new Set<string>(focusPath.map((node) => node.id))
  if (tip) {
    const visit = (id: string) => {
      for (const child of designChildren(tree, id)) {
        visible.add(child.id)
        visit(child.id)
      }
    }
    visit(tip.id)
  }

  const rows: DesignRow[] = []
  const visit = (parentId: string | null, depth: number) => {
    const children = designChildren(tree, parentId)
    for (const node of children) {
      if (!visible.has(node.id)) continue
      rows.push({
        id: node.id,
        title: node.title,
        kind: node.kind,
        status: node.status,
        tag: node.tag,
        depth,
        hasChildren: designChildren(tree, node.id).length > 0,
      })
      visit(node.id, depth + 1)
      // Folded direct siblings sit right where they would have been.
      const folded = designChildren(tree, node.id).filter((child) => !visible.has(child.id))
      if (folded.length > 0) {
        rows.push({
          id: `hidden:${node.id}`,
          title: `其他 ${folded.length} 个分支`,
          kind: node.kind,
          status: 'skipped',
          tag: '',
          depth: depth + 1,
          hasChildren: false,
          hiddenBranches: folded.length,
          synthetic: true,
        })
      }
    }
  }
  visit(null, 0)
  // Roots that are not on the branch at all still deserve one counted row.
  const roots = designChildren(tree, null).filter((node) => !visible.has(node.id))
  if (roots.length > 0) {
    rows.push({
      id: 'hidden:root',
      title: `其他 ${roots.length} 个分支`,
      kind: 'module',
      status: 'skipped',
      tag: '',
      depth: 0,
      hasChildren: false,
      hiddenBranches: roots.length,
      synthetic: true,
    })
  }
  return { rows, focused: true, hidden: tree.nodes.length - visible.size }
}
