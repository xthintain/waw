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
 * 脱离 stick-to-bottom 时：仅当「整块元素」都在视口顶之上，才把增高加到 scrollTop。
 * 不能只看元素顶边：全高内容包裹层永远贴在 -scrollTop，流式 thinking/正文在底部增高
 * 会被误当成视口上方补偿，把正在看的记录往下拽（抽搐、无法上翻）。
 */
export function scrollDeltaForGrowthAboveViewport(opts: {
  growth: number
  /** 变化前顶部相对滚动容器可视区顶部 */
  elementTopRelativeToViewport: number
  /** 变化前高度；用旧高度判断增高前是否整块在视口之上 */
  elementHeight: number
}): number {
  if (opts.growth === 0) return 0
  const bottom = opts.elementTopRelativeToViewport + opts.elementHeight
  if (bottom <= 1) return opts.growth
  return 0
}
