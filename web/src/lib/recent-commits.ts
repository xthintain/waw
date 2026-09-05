// 工程树主栏只展示最近若干次提交，避免整仓历史把对话挤走。
import type { TreeSnapshotNode } from '../stores/tree-types'

export const RECENT_COMMIT_LIMIT = 5

export function recentCommitWindow(
  nodes: readonly TreeSnapshotNode[],
  limit = RECENT_COMMIT_LIMIT,
): TreeSnapshotNode[] {
  return [...nodes]
    .sort((a, b) => (b.timeMs ?? 0) - (a.timeMs ?? 0) || b.seq - a.seq)
    .slice(0, limit)
}

export function windowParentId(
  node: TreeSnapshotNode,
  inWindow: ReadonlySet<string>,
): string | null {
  if (!node.parentId || !inWindow.has(node.parentId)) return null
  return node.parentId
}
