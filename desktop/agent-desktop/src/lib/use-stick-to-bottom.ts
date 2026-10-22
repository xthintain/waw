/**
 * Chat list stick-to-bottom: follow new output by default.
 * Stops when the user scrolls up / leaves the bottom; resumes only at absolute bottom
 * or via jumpToBottom(). Catches up on visibility/focus — background tabs often
 * throttle ResizeObserver / layout so follow would otherwise stall.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from 'react'

const AT_BOTTOM_PX = 4
const NEAR_BOTTOM_PX = 72

function distanceFromBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight
}

function isAtBottom(el: HTMLElement, thresholdPx = AT_BOTTOM_PX): boolean {
  return distanceFromBottom(el) <= thresholdPx
}

function isNearBottom(el: HTMLElement, thresholdPx = NEAR_BOTTOM_PX): boolean {
  return distanceFromBottom(el) <= thresholdPx
}

function isScrollUpward(prevScrollTop: number, nextScrollTop: number): boolean {
  return nextScrollTop < prevScrollTop - 0.5
}

export function useStickToBottom(
  deps: unknown[],
  /** When this changes (e.g. session id), re-arm follow. */
  resetKey?: unknown,
): {
  listRef: RefObject<HTMLDivElement>
  onScroll: (e: UIEvent<HTMLDivElement>) => void
  /** True while auto-following the latest output. */
  following: boolean
  /** Re-arm follow and jump to the end (FAB). */
  jumpToBottom: () => void
} {
  const listRef = useRef<HTMLDivElement>(null!)
  const followRef = useRef(true)
  const userDetachedRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const ignoreScrollRef = useRef(false)
  const contentKey = deps[0]
  const [following, setFollowing] = useState(true)

  const setFollow = useCallback((next: boolean) => {
    followRef.current = next
    setFollowing(next)
  }, [])

  const releaseIgnoreScroll = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ignoreScrollRef.current = false
      })
    })
  }, [])

  const scrollToEnd = useCallback(() => {
    const el = listRef.current
    if (!el) return
    ignoreScrollRef.current = true
    el.scrollTop = el.scrollHeight
    lastScrollTopRef.current = el.scrollTop
    releaseIgnoreScroll()
  }, [releaseIgnoreScroll])

  const jumpToBottom = useCallback(() => {
    userDetachedRef.current = false
    setFollow(true)
    scrollToEnd()
  }, [scrollToEnd, setFollow])

  const onScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (ignoreScrollRef.current) return
      const el = e.currentTarget
      const top = el.scrollTop
      const deltaUp = isScrollUpward(lastScrollTopRef.current, top)
      lastScrollTopRef.current = top

      if (deltaUp || (!userDetachedRef.current && !isNearBottom(el))) {
        userDetachedRef.current = true
        setFollow(false)
        return
      }

      if (userDetachedRef.current) {
        if (isAtBottom(el)) {
          userDetachedRef.current = false
          setFollow(true)
        } else {
          setFollow(false)
        }
        return
      }

      setFollow(isAtBottom(el) || isNearBottom(el))
    },
    [setFollow],
  )

  useLayoutEffect(() => {
    userDetachedRef.current = false
    setFollow(true)
    scrollToEnd()
  }, [resetKey, scrollToEnd, setFollow])

  useLayoutEffect(() => {
    if (!followRef.current) return
    scrollToEnd()
    // Deliberate: the caller owns the content deps it passes in `deps`.
  }, deps)

  // Content growth: observe the scroller + subtree. Also catch up when the
  // window becomes visible again (background tabs throttle observers).
  useEffect(() => {
    const el = listRef.current
    if (!el) return

    const maybeFollow = () => {
      if (followRef.current) scrollToEnd()
    }

    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => maybeFollow()) : null
    ro?.observe(el)

    const mo =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(() => maybeFollow()) : null
    mo?.observe(el, { childList: true, subtree: true, characterData: true })

    const onVisible = () => {
      if (document.visibilityState === 'visible') maybeFollow()
    }
    const onFocus = () => maybeFollow()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)

    return () => {
      ro?.disconnect()
      mo?.disconnect()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
    }
  }, [scrollToEnd, contentKey, resetKey])

  return { listRef, onScroll, following, jumpToBottom }
}
