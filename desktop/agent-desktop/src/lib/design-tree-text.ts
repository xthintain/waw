/**
 * 文本树的行（DFS），每行带 `tree(1)` 风格的连接符。
 *
 * 侧栏里不再用缩进列表：设计树按 monospace 逐行打印，层级由 `│  ` /
 * `├─ ` / `└─ ` 表达。这里只算前缀，渲染与状态颜色留在组件里。
 *
 * 根节点是森林：它们本身不带连接符，子节点从连接符开始，和 `tree` 命令
 * 输出多个目录时的读法一致。
 */
import type { DesignNode, DesignTree } from '@waw/shared-types'

export interface DesignTextRow {
  node: DesignNode
  /** 祖先留下的竖线，每级三个字符；根为空。 */
  guide: string
  /** 本行的 `├─ ` / `└─ `；根为空。 */
  prefix: string
  depth: number
  root: boolean
}

function childrenOf(tree: DesignTree, parentId: string | null): DesignNode[] {
  return tree.nodes.filter((node) => node.parentId === parentId).sort((a, b) => a.order - b.order)
}

export function designTextRows(tree: DesignTree): DesignTextRow[] {
  const rows: DesignTextRow[] = []
  const seen = new Set<string>()

  function walk(parentId: string | null, guide: string[], depth: number): void {
    const kids = childrenOf(tree, parentId)
    kids.forEach((node, index) => {
      if (seen.has(node.id)) return
      seen.add(node.id)
      const last = index === kids.length - 1
      const root = parentId === null
      rows.push({
        node,
        guide: guide.join(''),
        prefix: root ? '' : last ? '└─ ' : '├─ ',
        depth,
        root,
      })
      walk(node.id, root ? [] : [...guide, last ? '   ' : '│  '], depth + 1)
    })
  }

  walk(null, [], 0)
  return rows
}
