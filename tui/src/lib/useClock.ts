import { useEffect, useState } from 'react'

/** Wall clock + elapsed runtime, ticking once a second. */
export function useClock(startedAt: number): { now: number; runtime: number } {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return { now, runtime: now - startedAt }
}
