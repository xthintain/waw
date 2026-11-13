import { useEffect, useState } from 'react'

/**
 * Wall clock that keeps ticking while the app stays open.
 *
 * Relative labels ("3 分钟前", "昨天 04:03") are derived from this, not stored
 * on the session: a string computed once freezes as the app runs, and every
 * conversation touched in the same run ends up reading "刚刚" forever.
 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    // `0` reads the clock once and never ticks: a settled workflow run's
    // elapsed time comes from its `endedAt`, so a timer would only re-render.
    if (intervalMs <= 0) return
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])

  return now
}
