// 工程树节点搜索：按快照说明 / 描述模糊匹配，遍历顺序可选 DFS 或 BFS。
import type { TreeSnapshotNode } from '../stores/tree-types'

export type TreeWalkMode = 'dfs' | 'bfs'

function fold(s: string): string {
  return s.toLowerCase().replace(/\s+/g, '')
}

/** 整段包含，或按字符顺序的子序列（中间允许夹字）。 */
export function fuzzyMatch(haystack: string, query: string): boolean {
  const q = fold(query)
  if (!q) return false
  const h = fold(haystack)
  if (h.includes(q)) return true
  let i = 0
  for (const ch of h) {
    if (ch === q[i]) {
      i++
      if (i === q.length) return true
    }
  }
  return false
}

export function nodeSearchText(node: TreeSnapshotNode): string {
  const shortId = node.id.replace(/^sha256:/, '')
  return [node.message, node.branch, `#${node.seq}`, shortId].join('\n')
}

export function nodeMatchesQuery(node: TreeSnapshotNode, query: string): boolean {
  if (!query.trim()) return false
  return fuzzyMatch(nodeSearchText(node), query)
}

function childrenMap(nodes: TreeSnapshotNode[]): Map<string, TreeSnapshotNode[]> {
  const m = new Map<string, TreeSnapshotNode[]>()
  for (const n of nodes) m.set(n.id, [])
  const ids = new Set(nodes.map((n) => n.id))
  for (const n of nodes) {
    if (n.parentId && ids.has(n.parentId)) m.get(n.parentId)!.push(n)
  }
  for (const kids of m.values()) kids.sort((a, b) => a.seq - b.seq)
  return m
}

function rootsOf(nodes: TreeSnapshotNode[]): TreeSnapshotNode[] {
  const ids = new Set(nodes.map((n) => n.id))
  return nodes.filter((n) => !n.parentId || !ids.has(n.parentId)).sort((a, b) => a.seq - b.seq)
}

/** 从根遍历整棵树；同层子节点按 seq 升序。 */
export function walkTree(nodes: TreeSnapshotNode[], mode: TreeWalkMode): TreeSnapshotNode[] {
  const kids = childrenMap(nodes)
  const roots = rootsOf(nodes)
  const out: TreeSnapshotNode[] = []
  const seen = new Set<string>()

  if (mode === 'dfs') {
    const visit = (n: TreeSnapshotNode): void => {
      if (seen.has(n.id)) return
      seen.add(n.id)
      out.push(n)
      for (const c of kids.get(n.id) ?? []) visit(c)
    }
    for (const r of roots) visit(r)
    return out
  }

  const q = [...roots]
  while (q.length) {
    const n = q.shift()!
    if (seen.has(n.id)) continue
    seen.add(n.id)
    out.push(n)
    q.push(...(kids.get(n.id) ?? []))
  }
  return out
}

/** 按 DFS/BFS 访问顺序返回模糊匹配的节点。空查询返回空数组。 */
export function searchTree(
  nodes: TreeSnapshotNode[],
  query: string,
  mode: TreeWalkMode,
): TreeSnapshotNode[] {
  if (!query.trim()) return []
  return walkTree(nodes, mode).filter((n) => nodeMatchesQuery(n, query))
}
