import { useEffect, useState } from 'react'

/** Wall clock + elapsed runtime, ticking once a second. The runtime is 0 until
 *  a conversation starts (`startedAt` is null before the first message). */
export function useClock(startedAt: number | null): { now: number; runtime: number } {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return { now, runtime: startedAt ? now - startedAt : 0 }
}
