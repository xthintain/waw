// 聊天列表 stick-to-bottom：默认跟随最新内容；用户上滚打断；回到底部附近自动恢复跟随。
import { useCallback, useLayoutEffect, useRef, type RefObject, type UIEvent } from 'react'

const NEAR_BOTTOM_PX = 72

function distanceFromBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight
}

export function isNearBottom(el: HTMLElement, thresholdPx = NEAR_BOTTOM_PX): boolean {
  return distanceFromBottom(el) <= thresholdPx
}

export function useStickToBottom(deps: unknown[]): {
  listRef: RefObject<HTMLDivElement>
  onScroll: (e: UIEvent<HTMLDivElement>) => void
  stickToBottom: () => void
} {
  const listRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  /** 程序滚动时忽略 scroll 事件，避免误判为用户打断 */
  const ignoreScrollRef = useRef(false)
  const contentKey = deps[0]

  const scrollToEnd = useCallback(() => {
    const el = listRef.current
    if (!el) return
    ignoreScrollRef.current = true
    el.scrollTop = el.scrollHeight
    requestAnimationFrame(() => {
      ignoreScrollRef.current = false
    })
  }, [])

  const stickToBottom = useCallback(() => {
    followRef.current = true
    scrollToEnd()
  }, [scrollToEnd])

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    if (ignoreScrollRef.current) return
    followRef.current = isNearBottom(e.currentTarget)
  }, [])

  useLayoutEffect(() => {
    if (!followRef.current) return
    scrollToEnd()
  }, deps)

  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (!followRef.current) return
      scrollToEnd()
    })
    ro.observe(el)
    for (const child of Array.from(el.children)) {
      ro.observe(child)
    }
    return () => ro.disconnect()
  }, [scrollToEnd, contentKey])

  return { listRef, onScroll, stickToBottom }
}
