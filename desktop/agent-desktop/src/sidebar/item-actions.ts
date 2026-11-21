/**
 * 项目行 / 会话行右键菜单的条目。
 *
 * 两条行的操作集不同：项目多出「转为工程树 / 节点树 / 新增对话」，会话只有
 * 重命名 / 置顶 / 归档 / 删除。置顶与归档的文案随当前状态变化，删除单独成组
 * 并标危险色。
 */
import type { RowMenuEntry } from './row-menu'

export type ItemActionProps = {
  pinned: boolean
  archived: boolean
  onRename: () => void
  onPin: () => void
  onArchive: () => void
  onDelete: () => void
  /** 项目工作区：新增对话（会话行不传） */
  onNewChat?: () => void
  /** 本地项目：转为工程树（`.bdynd` + Git + 首快照） */
  onConvertTree?: () => void
  /** 工程树项目：打开节点树页面 */
  onNodeTree?: () => void
}

export function itemActions({
  pinned,
  archived,
  onRename,
  onPin,
  onArchive,
  onDelete,
  onNewChat,
  onConvertTree,
  onNodeTree,
}: ItemActionProps): RowMenuEntry[] {
  const entries: RowMenuEntry[] = []

  if (onConvertTree) {
    entries.push({
      id: 'convert-tree',
      label: '转为工程树',
      icon: 'tree',
      onSelect: onConvertTree,
    })
  }
  if (onNodeTree) {
    entries.push({ id: 'node-tree', label: '节点树', icon: 'tree', onSelect: onNodeTree })
  }
  if (onNewChat) {
    entries.push({ id: 'new-chat', label: '新增对话', icon: 'new-chat', onSelect: onNewChat })
  }
  if (entries.length > 0) entries.push('separator')

  entries.push(
    { id: 'rename', label: '重命名', icon: 'rename', onSelect: onRename },
    {
      id: 'pin',
      label: pinned ? '取消置顶' : '置顶',
      icon: 'pin',
      onSelect: onPin,
    },
    {
      id: 'archive',
      label: archived ? '取消归档' : '归档',
      icon: 'archive',
      onSelect: onArchive,
    },
    'separator',
    { id: 'delete', label: '删除', icon: 'trash', danger: true, onSelect: onDelete },
  )

  return entries
}
