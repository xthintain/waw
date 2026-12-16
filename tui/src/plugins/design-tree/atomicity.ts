/**
 * 原子性相关的纯辅助：给节点/执行单元挑出 `tag_not_atomic` 警告。
 *
 * `add_node` / `update_node` 只做软警告（不拒绝写入）；`cmd::design::run`
 * 在派发前用同一集合做硬拦截（可显式 `allow_non_atomic` 覆盖）。
 */
import type { DesignIssue, DesignNode, DesignTree } from '@waw/shared-types'
import { isExecutableLeaf } from './leaf.js'
import { tagAtomicityIssue } from './tag-rules.js'

/** `nodeIds` 里仍然是可执行叶子且 tag 非原子的节点问题；去重、保持输入顺序。 */
export function atomicityWarnings(
  tree: DesignTree,
  nodeIds: readonly (string | null | undefined)[],
): DesignIssue[] {
  const seen = new Set<string>()
  const issues: DesignIssue[] = []
  for (const id of nodeIds) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    const node = tree.nodes.find((row) => row.id === id)
    if (!node || !isExecutableLeaf(tree, node)) continue
    const issue = tagAtomicityIssue(node, true)
    if (issue) issues.push(issue)
  }
  return issues
}

/** 一个节点的原子性警告：它自己，以及（若存在）父节点——父节点可能因本次修改变成叶子。 */
export function atomicityWarningsForNode(
  tree: DesignTree,
  nodeId: string,
  extraIds: readonly (string | null | undefined)[] = [],
): DesignIssue[] {
  const node = tree.nodes.find((row) => row.id === nodeId)
  return atomicityWarnings(tree, [nodeId, node?.parentId, ...extraIds])
}

/** 本轮并行实现将派发的叶子里的 `tag_not_atomic` 问题。 */
export function nonAtomicUnitIssues(tree: DesignTree, nodeIds: readonly string[]): DesignIssue[] {
  return atomicityWarnings(tree, nodeIds)
}

export function nonAtomicIssuesMessage(issues: readonly DesignIssue[]): string {
  return `并行实现未启动：以下叶子不是原子计划：${issues
    .map((issue) => issue.message)
    .join('；')}。拆成兄弟叶子后重试，或显式传 allow_non_atomic: true 覆盖`
}

export function nodeTitle(tree: DesignTree, nodeId: string): string | undefined {
  return tree.nodes.find((node: DesignNode) => node.id === nodeId)?.title
}
