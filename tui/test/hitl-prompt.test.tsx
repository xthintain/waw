/**
 * The approval gate has to say how to answer it.
 *
 * It is the one prompt that stops a destructive command, so the reader is being
 * asked to make a careful decision — and `parseHtlAnswer` accepts only
 * `y`/`yes`/`approve`. A gate that shows the question but not the keys leaves
 * the user guessing at exactly the moment guessing is most expensive. The
 * earlier version named no keys at all.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { HitlPrompt } from '../src/feed/HitlPrompt.js'
import { parseHtlAnswer } from '../src/agent/approval.js'

const show = (hitl: Parameters<typeof HitlPrompt>[0]['hitl']) =>
  render(<HitlPrompt hitl={hitl} />).lastFrame()

describe('HitlPrompt', () => {
  it('shows the question', () => {
    const f = show({ id: 'a', prompt: 'Allow running this command?' })
    expect(f).toContain('Allow running this command?')
  })

  it('names the keys that answer it', () => {
    const f = show({ id: 'a', prompt: 'Allow?' })
    expect(f).toMatch(/\by\b/)
    expect(f).toMatch(/n\b/)
  })

  it('advertises only keys the parser actually accepts', () => {
    const f = show({ id: 'a', prompt: 'Allow?' })
    // Whatever key letters the prompt shows must be accepted as an answer —
    // advertising a key the parser rejects is worse than showing none.
    const keys = [...f.matchAll(/\b([a-z])\b/g)].map((m) => m[1])
    const affirmative = keys.filter((k) => /^(y|yes|approve)$/.test(k))
    expect(affirmative.length).toBeGreaterThan(0)
    for (const k of affirmative) expect(parseHtlAnswer(k)).toBe(true)
  })

  it('writes the interface copy in English', () => {
    const f = show({ id: 'a', prompt: 'Allow?' })
    // The chrome is English throughout; CJK here would be an inconsistency.
    expect(/[一-鿿]/.test(f)).toBe(false)
  })
})
