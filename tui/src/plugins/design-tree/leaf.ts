/**
 * 唯一「可执行叶子」判定：`capability` / `description` 且没有子节点。
 *
 * 分组用的 capability/description（下面还有子 capability/description）只是
 * 计划容器，不派发实现 agent；并行实现（`run/plan.ts`）、原子性检查
 * （`tree.ts`）、工具警告与桌面运行条都按这个定义走。
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'

export function isExecutableLeaf(tree: DesignTree, node: DesignNode): boolean {
  if (node.kind !== 'capability' && node.kind !== 'description') return false
  return !tree.nodes.some((row) => row.parentId === node.id)
}
