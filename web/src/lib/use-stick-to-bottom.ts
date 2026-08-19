// 聊天列表 stick-to-bottom：默认跟随最新内容；用户上滚打断；仅滚到绝对底部才恢复跟随。
import { useCallback, useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from 'react'

/** 判定「在底部」：恢复自动跟随须更严格，避免快滚时误触 */
const AT_BOTTOM_PX = 4
/** 判定「靠近底部」：仅用于从未打断时的初始跟随 */
const NEAR_BOTTOM_PX = 72
/** 离开底部超过此距离才显示「回到底部」按钮，避免轻微滚动闪烁 */
const JUMP_BUTTON_PX = 120

function distanceFromBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight
}

export function isAtBottom(el: HTMLElement, thresholdPx = AT_BOTTOM_PX): boolean {
  return distanceFromBottom(el) <= thresholdPx
}

export function isNearBottom(el: HTMLElement, thresholdPx = NEAR_BOTTOM_PX): boolean {
  return distanceFromBottom(el) <= thresholdPx
}

/** 用户向上滚动（含触控板快滑） */
export function isScrollUpward(prevScrollTop: number, nextScrollTop: number): boolean {
  return nextScrollTop < prevScrollTop - 0.5
}

export function useStickToBottom(deps: unknown[]): {
  listRef: RefObject<HTMLDivElement>
  onScroll: (e: UIEvent<HTMLDivElement>) => void
  stickToBottom: () => void
  /** 离开底部时为 true，供「一键到底」按钮显示 */
  showJumpToBottom: boolean
} {
  const listRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  /** 用户曾主动上滚离开底部；恢复跟随须滚到绝对底部 */
  const userDetachedRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  /** 程序滚动时忽略 scroll 事件，避免误判为用户打断 */
  const ignoreScrollRef = useRef(false)
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)
  const contentKey = deps[0]

  const releaseIgnoreScroll = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ignoreScrollRef.current = false
      })
    })
  }, [])

  const syncJumpButton = useCallback((el: HTMLElement) => {
    setShowJumpToBottom(distanceFromBottom(el) > JUMP_BUTTON_PX)
  }, [])

  const scrollToEnd = useCallback(() => {
    const el = listRef.current
    if (!el) return
    ignoreScrollRef.current = true
    el.scrollTop = el.scrollHeight
    lastScrollTopRef.current = el.scrollTop
    setShowJumpToBottom(false)
    releaseIgnoreScroll()
  }, [releaseIgnoreScroll])

  const stickToBottom = useCallback(() => {
    followRef.current = true
    userDetachedRef.current = false
    scrollToEnd()
  }, [scrollToEnd])

  const onScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (ignoreScrollRef.current) return
      const el = e.currentTarget
      const top = el.scrollTop
      const deltaUp = isScrollUpward(lastScrollTopRef.current, top)
      lastScrollTopRef.current = top
      syncJumpButton(el)

      if (deltaUp || (!userDetachedRef.current && !isNearBottom(el))) {
        userDetachedRef.current = true
        followRef.current = false
        return
      }

      if (userDetachedRef.current) {
        // 快滚向下时不要用「靠近底部」误判为恢复跟随；必须到达绝对底部
        if (isAtBottom(el)) {
          userDetachedRef.current = false
          followRef.current = true
        } else {
          followRef.current = false
        }
        return
      }

      followRef.current = isAtBottom(el) || isNearBottom(el)
    },
    [syncJumpButton],
  )

  useLayoutEffect(() => {
    if (!followRef.current) return
    scrollToEnd()
  }, deps)

  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (!followRef.current) {
        syncJumpButton(el)
        return
      }
      scrollToEnd()
    })
    ro.observe(el)
    for (const child of Array.from(el.children)) {
      ro.observe(child)
    }
    return () => ro.disconnect()
  }, [scrollToEnd, contentKey, syncJumpButton])

  return { listRef, onScroll, stickToBottom, showJumpToBottom }
}
