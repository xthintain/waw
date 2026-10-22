/** Design board — 00 System tokens. Ink renders these as ANSI colors (truecolor). */
const BASE = {
  bg: '#0A0E16',
  panel: '#0D1320',
  line: '#1B2536',
  line2: '#2A3550', // divider lines — one step brighter than `line` so the turn frame reads
  ink: '#D8E0EE',
  dim: '#5B6B80',
  accent: '#45E0C0', // signal teal — the one memorable accent
  tool: '#7FA9F0', // sky
  think: '#9D8CFF', // violet — thinking header / frame accents
  thinkText: '#8A93B8', // pale periwinkle — reasoning body (quiet, secondary)
  thinkCrest: '#CBD4EA', // shimmer crest (the travelling highlight)
  thinkTrough: '#6E7794', // shimmer trough (resting state)
  ok: '#4ADE80',
  err: '#FA6B6B',
  warn: '#F5B942',
  userband: '#122428',
  // ── fenced-code syntax (see stream/tone.ts for the mapping) ──
  // Only three are new: a keyword violet, a string green and a number amber.
  // `comment` reuses `dim` and `name` reuses `tool`, so the syntax set reads as
  // part of the same palette rather than a second, competing one.
  kw: '#C792EA', // violet — the code's skeleton (import / def / fn)
  str: '#A8D98A', // green — string literals, quotes included
  num: '#F78C6C', // amber — numeric literals
  out: '#8A93B8', // desaturated periwinkle — tool output, below the answer
}

export type Theme = Record<keyof typeof BASE, string>

/**
 * The LIVE palette.
 *
 * A reassigned binding rather than a constant plus a provider: every consumer reads
 * `theme.x` while rendering, so the next frame after a reassignment draws the new
 * value and nothing has to be threaded through the component tree.
 */
export let theme: Theme = BASE

/**
 * Restyle, keeping the palette valid.
 *
 * Only keys that exist and values that are six-digit hex: Ink throws on a colour it
 * cannot parse, and a bad string from a config file would take the whole frame down
 * rather than mis-colour one chip.
 */
export function applyTheme(patch: Partial<Record<keyof Theme, unknown>>): string[] {
  const next: Theme = { ...theme }
  const applied: string[] = []
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in next)) continue
    if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) continue
    next[k as keyof Theme] = v
    applied.push(k)
  }
  if (applied.length > 0) theme = next
  return applied
}
