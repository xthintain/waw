import { useEffect, useState } from 'react'
import { THINKING_PHRASE_ROTATE_MS, thinkingPhrase, thinkingPhraseSeed } from './thinking-phrases'

/**
 * The line a status card shows while the model is thinking; null otherwise.
 *
 * Two places mirror each other (the strip above the composer and the meta line
 * in the conversation card), so the rotation lives here instead of a timer in
 * each. `key` seeds the opening line — session plus run start — so two runs do
 * not begin on the same phrase and a re-render never reshuffles one mid-think.
 */
export function useThinkingPhrase(active: boolean, key: string): string | null {
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setTick((v) => v + 1), THINKING_PHRASE_ROTATE_MS)
    return () => window.clearInterval(id)
  }, [active])

  return active ? thinkingPhrase(thinkingPhraseSeed(key) + tick) : null
}
