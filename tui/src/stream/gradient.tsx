import { Text } from 'ink'

import { theme } from '../theme.js'

/**
 * Text width available to one annotated body line (undefined ⇒ unknown).
 *
 * ONE expression for both consumers: the renderer folds/splits against it and
 * the row budget measures against it. Two slightly different widths is exactly
 * how a line under-counts one row and the stream overflows its box. The floor
 * keeps a divider sane on a very narrow terminal; it is part of the shared
 * value, so it cannot shift one side without the other.
 */

export function lerpColor(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16))
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16))
  const mix = pa.map((v, i) => Math.round(v + (pb[i]! - v) * t))
  return '#' + mix.map((v) => v.toString(16).padStart(2, '0')).join('')
}

/**
 * The label's rolling ramp — accent → sky → think → accent, sampled at `STEPS`
 * colors so a word reads as a smooth gradient instead of three hard bands.
 * Built once; the frame `phase` simply rotates which sample each letter shows.
 */
const STEPS = 12
const RAMP: string[] = (() => {
  const stops = [theme.accent, theme.tool, theme.think] as const
  const per = STEPS / stops.length
  const out: string[] = []
  for (let s = 0; s < stops.length; s++) {
    const a = stops[s]!
    const b = stops[(s + 1) % stops.length]!
    for (let k = 0; k < per; k++) out.push(lerpColor(a, b, k / per))
  }
  return out
})()

/**
 * Pure: the ramp color for the letter at `i` of a `len`-letter word at frame
 * `phase`. Advancing the phase shifts every letter one ramp step, so the
 * gradient appears to flow across the label while the agent is working.
 */
export function gradientColor(i: number, len: number, phase: number): string {
  const t = len <= 1 ? 0 : i / (len - 1)
  const idx = (Math.round(t * (RAMP.length - 1)) + phase) % RAMP.length
  return RAMP[idx]!
}

/** Render `text` as a per-letter colored gradient (bold, like the static label). */
export function gradientText(text: string, phase: number) {
  const len = text.length
  if (len === 0) return null
  return (
    <Text>
      {[...text].map((ch, i) => (
        <Text key={i} color={gradientColor(i, len, phase)} bold>
          {ch}
        </Text>
      ))}
    </Text>
  )
}

/**
 * The turn frame's left rail. `┃` (U+2503) sits in the same code block as the
 * `─` used for the lines — plain narrow width everywhere, unlike the old `◈`
 * whose East-Asian-Ambiguous width made CJK terminals draw the frame askew.
 * Active turn → accent; settled turns dim to a quiet spine.
 */
