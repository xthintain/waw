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
/**
 * How long after the last scroll event the FAB may appear.
 *
 * WebKitGTK (the desktop webview) repaints the scrolled region in software when
 * an absolutely-positioned element with a shadow overlaps it. The jump button
 * only exists while detached, which made upward scrolling measurably slower
 * than downward (19.7ms vs 16.7ms average, p95 40ms vs 17ms). Keeping it out of
 * the way until the wheel/trackpad goes quiet restores full-rate scrolling.
 */
const JUMP_IDLE_MS = 280
/**
 * How long a queued follow frame may go unexecuted before it is treated as
 * dropped (occluded webview) and replaced. Normal frames run in ~16ms.
 */
const RAF_STALE_MS = 250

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
  /** True when the jump FAB should be painted (only after scrolling stops). */
  showJump: boolean
  /** Re-arm follow and jump to the end (FAB). */
  jumpToBottom: () => void
} {
  const listRef = useRef<HTMLDivElement>(null!)
  const followRef = useRef(true)
  const userDetachedRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const ignoreScrollRef = useRef(false)
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollRafRef = useRef<number | null>(null)
  const rafScheduledAtRef = useRef(0)
  const rafWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const contentKey = deps[0]
  const [showJump, setShowJump] = useState(false)

  const clearJumpTimer = useCallback(() => {
    if (jumpTimerRef.current == null) return
    clearTimeout(jumpTimerRef.current)
    jumpTimerRef.current = null
  }, [])

  const setFollow = useCallback(
    (next: boolean) => {
      followRef.current = next
      if (next) {
        clearJumpTimer()
        setShowJump(false)
      }
    },
    [clearJumpTimer],
  )

  const releaseIgnoreScroll = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ignoreScrollRef.current = false
      })
    })
  }, [])

  const doScrollToEnd = useCallback(() => {
    const el = listRef.current
    if (!el) return
    ignoreScrollRef.current = true
    el.scrollTop = el.scrollHeight
    lastScrollTopRef.current = el.scrollTop
    releaseIgnoreScroll()
  }, [releaseIgnoreScroll])

  /**
   * One scroll per frame. During streaming both the content-effect and the
   * MutationObserver want to follow at the same instant; without coalescing
   * each forced `scrollHeight` layout ran twice per frame — twice the reflow
   * cost in a software-painted webview, for the same position.
   *
   * A frame that never runs must not own the follow. WebKitGTK suspends
   * animation frames for an occluded window (the user switched workspace or
   * another window covers WAW), and a callback dropped that way leaves the id
   * pending forever — every later follow call would see a pending frame and
   * return, so the transcript stopped following for the rest of the session.
   * Normal bursts are still settled within one frame; a frame older than
   * RAF_STALE_MS is treated as dropped and replaced.
   */
  const clearWatchdog = useCallback(() => {
    if (rafWatchdogRef.current == null) return
    clearTimeout(rafWatchdogRef.current)
    rafWatchdogRef.current = null
  }, [])

  const scrollToEnd = useCallback(() => {
    if (scrollRafRef.current != null) {
      if (performance.now() - rafScheduledAtRef.current < RAF_STALE_MS) return
      cancelAnimationFrame(scrollRafRef.current)
      scrollRafRef.current = null
      // The frame is not coming. If the page counts as visible (WebKitGTK
      // throttles frames for an occluded window without changing visibility),
      // position now rather than waiting for a paint that may never come.
      if (document.visibilityState === 'visible') {
        doScrollToEnd()
        return
      }
    }
    rafScheduledAtRef.current = performance.now()
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      clearWatchdog()
      doScrollToEnd()
    })
    // Timers keep running when frames do not. One growth event while the
    // window is hidden would otherwise leave the follow waiting forever.
    clearWatchdog()
    rafWatchdogRef.current = setTimeout(() => {
      rafWatchdogRef.current = null
      if (scrollRafRef.current == null) return
      cancelAnimationFrame(scrollRafRef.current)
      scrollRafRef.current = null
      // The user may have scrolled away while the frame was stuck; a late
      // catch-up must not pull them back down.
      if (followRef.current) doScrollToEnd()
    }, RAF_STALE_MS)
  }, [doScrollToEnd, clearWatchdog])

  const jumpToBottom = useCallback(() => {
    userDetachedRef.current = false
    clearJumpTimer()
    setShowJump(false)
    setFollow(true)
    scrollToEnd()
  }, [clearJumpTimer, scrollToEnd, setFollow])

  const onScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (ignoreScrollRef.current) return
      // Any live scroll hides the FAB; it reappears only once the gesture ends.
      clearJumpTimer()
      setShowJump(false)
      const el = e.currentTarget
      const top = el.scrollTop
      const deltaUp = isScrollUpward(lastScrollTopRef.current, top)
      lastScrollTopRef.current = top

      if (deltaUp || (!userDetachedRef.current && !isNearBottom(el))) {
        userDetachedRef.current = true
        setFollow(false)
      } else if (userDetachedRef.current) {
        if (isAtBottom(el)) {
          userDetachedRef.current = false
          setFollow(true)
        } else {
          setFollow(false)
        }
      } else {
        setFollow(isAtBottom(el) || isNearBottom(el))
      }

      if (!followRef.current) {
        jumpTimerRef.current = setTimeout(() => {
          jumpTimerRef.current = null
          setShowJump(true)
        }, JUMP_IDLE_MS)
      }
    },
    [clearJumpTimer, setFollow],
  )

  useLayoutEffect(() => {
    userDetachedRef.current = false
    setFollow(true)
    // Session switch: position synchronously, not a frame late.
    doScrollToEnd()
  }, [resetKey, doScrollToEnd, setFollow])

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

    // Catch up WITHOUT a frame: the webview was hidden, so any frame queued
    // while it was hidden may be the one that was dropped.
    const catchUp = () => {
      if (followRef.current) doScrollToEnd()
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') catchUp()
    }
    const onFocus = () => catchUp()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)

    return () => {
      ro?.disconnect()
      mo?.disconnect()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
    }
  }, [scrollToEnd, doScrollToEnd, contentKey, resetKey])

  // A pending timer must not outlive the transcript (session switch/unmount),
  // and neither may a pending follow frame.
  useEffect(
    () => () => {
      clearJumpTimer()
      clearWatchdog()
      if (scrollRafRef.current != null) {
        cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
    },
    [clearJumpTimer, clearWatchdog],
  )

  return { listRef, onScroll, showJump, jumpToBottom }
}
