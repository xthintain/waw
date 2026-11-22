/**
 * Rows and edges for the node-tree workspace.
 *
 * Pure geometry only — no DOM, no store. The canvas draws what this returns:
 * one row per node (newest first, like the sidebar timeline) and one edge per
 * parent link. A link that also changes branch is a fork.
 *
 * Lane rules: a child continues its parent's lane, a node whose branch differs
 * from its parent's starts a lane of its own, and a branch keeps that lane for
 * the rest of its history. When a project has more branches than the layout can
 * show (`maxLanes`), later branches share lanes; the branch chip on each row
 * still says which line a node belongs to, so nothing becomes ambiguous — it
 * only becomes compact.
 */

export type NodeTreeSourceNode = {
  id: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  kind: 'native' | 'git' | 'merge'
  restorable: boolean
  sessionId: string | null
  gitSha?: string
  forkedFrom?: { id: string; branch: string }
  /** Extra parents: this node is a merge of the primary parent and these. */
  mergeSources?: string[]
}

export type NodeTreeRow<T extends NodeTreeSourceNode = NodeTreeSourceNode> = {
  node: T
  lane: number
  isHead: boolean
  /** Starts a line of its own: its parent sits on another branch. */
  isFork: boolean
  /** Has more than one parent; drawn as a double ring. */
  isMerge: boolean
  /** The row's vertical slot, 0 = newest. */
  index: number
}

export type NodeTreeEdge = {
  from: string
  to: string
  fromLane: number
  toLane: number
  kind: 'line' | 'fork' | 'merge'
}

export type NodeTreeLayoutResult<T extends NodeTreeSourceNode = NodeTreeSourceNode> = {
  rows: NodeTreeRow<T>[]
  edges: NodeTreeEdge[]
  /** Lanes in use (≤ maxLanes). */
  laneCount: number
  /** Distinct branches that had to share a lane with another branch. */
  sharedBranches: number
}

export const NODE_TREE_ROW_HEIGHT = 30
export const NODE_TREE_LANE_WIDTH = 22

export function nodeTreeLayout<T extends NodeTreeSourceNode>(
  nodes: T[],
  checkoutId: string,
  options: { maxLanes: number },
): NodeTreeLayoutResult<T> {
  const maxLanes = Math.max(1, Math.floor(options.maxLanes))
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const chronological = [...nodes].sort((a, b) => a.timeMs - b.timeMs || a.seq - b.seq)

  const laneByBranch = new Map<string, number>()
  const usedLanes = new Set<number>()
  const laneOf = new Map<string, number>()
  let laneCursor = 0

  /** First lane no branch owns; if all are taken, share round-robin. */
  const assignBranch = (branch: string): number => {
    const known = laneByBranch.get(branch)
    if (known !== undefined) return known
    for (let step = 0; step < maxLanes; step += 1) {
      const lane = (laneCursor + step) % maxLanes
      if (usedLanes.has(lane)) continue
      laneCursor = lane + 1
      usedLanes.add(lane)
      laneByBranch.set(branch, lane)
      return lane
    }
    const lane = laneCursor % maxLanes
    laneCursor += 1
    laneByBranch.set(branch, lane)
    return lane
  }

  for (const node of chronological) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    const parentLane = parent ? (laneOf.get(parent.id) ?? 0) : 0
    const forks = Boolean(parent && parent.branch !== node.branch)
    const lane = forks || !parent ? assignBranch(node.branch) : parentLane
    if (!laneByBranch.has(node.branch)) laneByBranch.set(node.branch, lane)
    laneOf.set(node.id, lane)
  }

  const orderedIds = [...chronological].reverse()
  const rows: NodeTreeRow<T>[] = orderedIds.map((node, index) => {
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    return {
      node,
      lane: laneOf.get(node.id) ?? 0,
      isHead: node.id === checkoutId,
      isFork: Boolean(node.forkedFrom) || Boolean(parent && parent.branch !== node.branch),
      isMerge: Boolean(node.mergeSources?.length) || node.kind === 'merge',
      index,
    }
  })

  const edges: NodeTreeEdge[] = []
  for (const node of chronological) {
    if (node.parentId && byId.has(node.parentId)) {
      const parent = byId.get(node.parentId)!
      edges.push({
        from: parent.id,
        to: node.id,
        fromLane: laneOf.get(parent.id) ?? 0,
        toLane: laneOf.get(node.id) ?? 0,
        kind: parent.branch !== node.branch ? 'fork' : 'line',
      })
    }
    for (const sourceId of node.mergeSources ?? []) {
      if (!byId.has(sourceId)) continue
      edges.push({
        from: sourceId,
        to: node.id,
        fromLane: laneOf.get(sourceId) ?? 0,
        toLane: laneOf.get(node.id) ?? 0,
        kind: 'merge',
      })
    }
  }

  const distinctBranches = new Set(nodes.map((node) => node.branch)).size
  return {
    rows,
    edges,
    laneCount: Math.min(maxLanes, Math.max(1, new Set(laneOf.values()).size)),
    sharedBranches: Math.max(0, distinctBranches - maxLanes),
  }
}
