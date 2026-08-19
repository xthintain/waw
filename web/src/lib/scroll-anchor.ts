/** 上翻/prepend 后保持视口：用锚点消息相对滚动容器可视区顶部的距离还原。 */

/** 锚点顶部相对滚动容器可视区顶部（px）。 */
export function captureAnchorTopInView(opts: { containerTop: number; anchorTop: number }): number {
  return opts.anchorTop - opts.containerTop
}

/**
 * prepend/增高后：若锚点相对视口顶的距离从 prev 变成了 next，
 * 需把 scrollTop 增加 (next - prev)，才能把锚点拉回原视觉位置。
 */
export function scrollDeltaToRestoreAnchor(opts: {
  previousTopInView: number
  currentTopInView: number
}): number {
  return opts.currentTopInView - opts.previousTopInView
}

/**
 * 脱离 stick-to-bottom 时：仅当增高发生在视口上方（或贴顶），才把 delta 加到 scrollTop，
 * 避免下方流式增高把正在看的内容顶走。
 */
export function scrollDeltaForGrowthAboveViewport(opts: {
  growth: number
  /** 变化元素顶部相对滚动容器可视区顶部（getBoundingClientRect 差） */
  elementTopRelativeToViewport: number
}): number {
  if (opts.growth === 0) return 0
  // 元素顶边在视口顶边之上（或刚好贴顶）→ 增高会把视口内内容下推
  if (opts.elementTopRelativeToViewport < 1) return opts.growth
  return 0
}
