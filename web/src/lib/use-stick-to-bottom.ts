// 聊天列表 stick-to-bottom：默认跟随最新内容；用户上滚打断；仅滚到绝对底部才恢复跟随。
// 脱离底部时：视口上方内容增高（图片/Markdown）补偿 scrollTop，避免视口内容被顶走。
import { useCallback, useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from 'react'
import { scrollDeltaForGrowthAboveViewport } from './scroll-anchor'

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
  const childHeightRef = useRef(new WeakMap<Element, number>())
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)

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

  const detachFromFollow = useCallback(
    (el: HTMLElement, top: number) => {
      userDetachedRef.current = true
      followRef.current = false
      ignoreScrollRef.current = false
      lastScrollTopRef.current = top
      syncJumpButton(el)
    },
    [syncJumpButton],
  )

  const onScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      const top = el.scrollTop
      const deltaUp = isScrollUpward(lastScrollTopRef.current, top)
      // 程序 scrollToEnd 期间仍可能夹进用户上翻；不能整段丢弃，否则 thinking/正文流式时无法离开底部
      if (ignoreScrollRef.current) {
        if (deltaUp) {
          detachFromFollow(el, top)
        }
        return
      }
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
    [syncJumpButton, detachFromFollow],
  )

  useLayoutEffect(() => {
    if (!followRef.current) return
    scrollToEnd()
  }, deps)

  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const heights = childHeightRef.current

    const ro = new ResizeObserver((entries) => {
      if (followRef.current) {
        scrollToEnd()
        return
      }

      const parentRect = el.getBoundingClientRect()
      let delta = 0
      for (const entry of entries) {
        const target = entry.target
        if (!(target instanceof HTMLElement) || target === el) continue
        const newH = target.getBoundingClientRect().height
        const oldH = heights.get(target)
        heights.set(target, newH)
        if (oldH === undefined) continue
        const growth = newH - oldH
        if (growth === 0) continue
        const relTop = target.getBoundingClientRect().top - parentRect.top
        delta += scrollDeltaForGrowthAboveViewport({
          growth,
          elementTopRelativeToViewport: relTop,
          elementHeight: oldH,
        })
      }
      if (delta !== 0) {
        ignoreScrollRef.current = true
        el.scrollTop += delta
        lastScrollTopRef.current = el.scrollTop
        releaseIgnoreScroll()
      }
      syncJumpButton(el)
    })

    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const n of m.addedNodes) observeRows(n as Element)
      }
    })
    const observeRows = (node: Element) => {
      if (!(node instanceof HTMLElement) || node === el) return
      // 全高包裹层（chat-canvas-inner / 虚拟列表 spacer）顶边永远在 -scrollTop，
      // 不能按「顶边在视口上」补偿，否则底部流式增高会抽搐。
      const wrapsFullList =
        node.classList.contains('chat-canvas-inner') ||
        node.getBoundingClientRect().height >= el.scrollHeight - 2
      if (wrapsFullList) {
        mo.observe(node, { childList: true })
        for (const child of Array.from(node.children)) observeRows(child)
        return
      }
      heights.set(node, node.getBoundingClientRect().height)
      ro.observe(node)
    }
    mo.observe(el, { childList: true })
    for (const child of Array.from(el.children)) observeRows(child)

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) detachFromFollow(el, el.scrollTop)
    }
    let touchY = 0
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? 0
    }
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchY
      if (y - touchY > 2) detachFromFollow(el, el.scrollTop)
      touchY = y
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })

    return () => {
      ro.disconnect()
      mo.disconnect()
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
    }
  }, [scrollToEnd, syncJumpButton, releaseIgnoreScroll, detachFromFollow])

  return { listRef, onScroll, stickToBottom, showJumpToBottom }
}
