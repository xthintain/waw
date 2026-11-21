/**
 * 侧栏行右键菜单的模型与落点计算。
 *
 * 行的操作不再以浮层芯片常驻在行上：右键（或聚焦行后按菜单键 / Shift+F10）
 * 打开菜单，菜单项就是原来那组操作。这里只放纯数据与纯几何，渲染在
 * `RowMenu.tsx`，条目由 `item-actions.ts` 生成。
 */

export type RowMenuIcon = 'tree' | 'new-chat' | 'rename' | 'pin' | 'archive' | 'trash'

export type RowMenuAction = {
  id: string
  label: string
  icon?: RowMenuIcon
  /** 删除这类不可恢复的操作：菜单里用危险色。 */
  danger?: boolean
  onSelect: () => void
}

/** `'separator'` 在相邻两组操作之间画一条分隔线。 */
export type RowMenuEntry = RowMenuAction | 'separator'

export type RowMenuRequest = {
  /** 屏幕坐标（`MouseEvent.clientX/clientY`），已含 UI 缩放。 */
  x: number
  y: number
  /** 读屏用：这是哪一行的菜单。 */
  label: string
  items: RowMenuEntry[]
  /** 键盘打开时用来把焦点还回去。 */
  trigger?: HTMLElement | null
  fromKeyboard?: boolean
}

/** 菜单与窗口边缘的最小距离，屏幕像素。 */
export const ROW_MENU_EDGE = 8

/**
 * 把菜单放进窗口内。
 *
 * `pointer` / `viewport` 是屏幕像素，`size` 是菜单的 layout 尺寸（未乘缩放），
 * 返回的 `left` / `top` 是 layout 长度，可直接写给 `position: fixed`
 * （`documentElement` 的 CSS zoom 会再乘回去）。
 */
export function placeMenu(
  pointer: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  zoom: number,
): { left: number; top: number } {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const width = Math.max(0, size.width) * factor
  const height = Math.max(0, size.height) * factor
  // 靠近右/下边缘时翻到指针的左侧/上方。
  let left = pointer.x + width > viewport.width - ROW_MENU_EDGE ? pointer.x - width : pointer.x
  let top = pointer.y + height > viewport.height - ROW_MENU_EDGE ? pointer.y - height : pointer.y
  const maxLeft = Math.max(ROW_MENU_EDGE, viewport.width - ROW_MENU_EDGE - width)
  const maxTop = Math.max(ROW_MENU_EDGE, viewport.height - ROW_MENU_EDGE - height)
  left = Math.min(Math.max(left, ROW_MENU_EDGE), maxLeft)
  top = Math.min(Math.max(top, ROW_MENU_EDGE), maxTop)
  return { left: left / factor, top: top / factor }
}
