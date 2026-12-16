/**
 * 上游变更/打回时让下游失效（纯规则）。
 *
 * 当上游节点的计划被改（退回 pending）或被用户打回时，所有传递依赖它的
 * 下游节点里已经确认/待确认的结论都建立在旧实现上，必须退回 pending 并清掉
 * 确认。`in_progress` / `pending` / `blocked` / `skipped` 不动。
 */
import type { DesignNode } from '@waw/shared-types'

export interface CascadedNode {
  id: string
  title: string
}

export interface CascadeResult {
  nodes: DesignNode[]
  cascaded: CascadedNode[]
}

/** All nodes transitively depending on `upstreamId`, in tree order. */
export function dependentIds(nodes: readonly DesignNode[], upstreamId: string): Set<string> {
  const dependents = new Map<string, string[]>()
  for (const node of nodes) {
    for (const dep of node.dependsOn ?? []) {
      const list = dependents.get(dep) ?? []
      list.push(node.id)
      dependents.set(dep, list)
    }
  }
  const out = new Set<string>()
  const queue = [...(dependents.get(upstreamId) ?? [])]
  while (queue.length > 0) {
    const id = queue.shift()!
    if (out.has(id) || id === upstreamId) continue
    out.add(id)
    for (const next of dependents.get(id) ?? []) {
      if (!out.has(next)) queue.push(next)
    }
  }
  return out
}

export function resetDependentNodes(
  nodes: readonly DesignNode[],
  upstreamId: string,
  upstreamTitle: string,
  at: string,
): CascadeResult {
  const affected = dependentIds(nodes, upstreamId)
  const cascaded: CascadedNode[] = []
  const next = nodes.map((row) => {
    if (!affected.has(row.id)) return row
    if (row.status !== 'awaiting_confirmation' && row.status !== 'done') return row
    cascaded.push({ id: row.id, title: row.title })
    const updated: DesignNode = {
      ...row,
      status: 'pending',
      note: `上游「${upstreamTitle}」变更，需重新实现/确认`,
      updatedAt: at,
    }
    delete updated.confirmedAt
    return updated
  })
  return { nodes: next, cascaded }
}
