/**
 * Palette and glyphs — the whole visual vocabulary of the TUI in one place.
 *
 * TWO PROBLEMS THIS SOLVES
 *
 * 1. THE PALETTE WAS DARK-ONLY. It was tuned against `#0A0E16`, and the app does
 *    not paint its own background — it draws over whatever the terminal has. On
 *    a light terminal (the shipped default was a `#f4eef1` kitty with a photo
 *    behind it) `ink` measured 1.16:1 against the actual background: text was
 *    there, and unreadable. Every token now has a light and a dark value, and
 *    the app picks a variant by asking the terminal (see `lib/terminal-theme`).
 *
 * 2. THE GLYPHS WERE BORROWED. Sixteen of the drawn symbols are absent from
 *    JetBrains Mono (and from most programming monos), so they fell back to
 *    FreeSerif / Adwaita / FreeMono per glyph: mixed stroke weights, mixed
 *    heights, mixed baselines on the same row. `glyph()` only hands out
 *    characters a monospaced font actually has — `glyphs.test.ts` checks every
 *    one against the font's cmap, so a regression fails the fast suite instead
 *    of showing up as "hard to read".
 *
 * Consumers read `theme.x` while rendering, so a reassignment reaches the next
 * frame with nothing threaded through the component tree.
 */

type Tokens = {
  bg: string
  panel: string
  line: string
  line2: string
  ink: string
  dim: string
  accent: string
  tool: string
  think: string
  thinkText: string
  thinkCrest: string
  thinkTrough: string
  ok: string
  err: string
  warn: string
  userband: string
  kw: string
  str: string
  num: string
  out: string
  /** Ink drawn ON an accent fill (`hl` spans, the selected row). */
  onAccent: string
}

/**
 * Dark: the original board palette, kept byte-identical so a dark terminal sees
 * no change. Ratios against `bg` are 6.4:1 or better except the two structural
 * greys, which are lines, not text.
 */
const DARK: Tokens = {
  bg: '#0A0E16',
  panel: '#0D1320',
  line: '#1B2536',
  line2: '#2A3550', // divider lines — one step brighter than `line` so the turn frame reads
  ink: '#D8E0EE',
  dim: '#74849C', // was #5B6B80 = 3.55:1 on bg, below AA
  accent: '#45E0C0', // signal teal — the one memorable accent
  tool: '#7FA9F0', // sky
  think: '#9D8CFF', // violet — thinking header / frame accents
  thinkText: '#8A93B8', // pale periwinkle — reasoning body (quiet, secondary)
  thinkCrest: '#CBD4EA',
  thinkTrough: '#6E7794',
  ok: '#4ADE80',
  err: '#FA6B6B',
  warn: '#F5B942',
  userband: '#122428',
  kw: '#C792EA',
  str: '#A8D98A',
  num: '#F78C6C',
  out: '#8A93B8',
  onAccent: '#04140F',
}

/**
 * Light: the same hues taken to a depth that reads on a paper-coloured terminal.
 *
 * Not a tint of the dark set — a teal that glows on near-black is 1.45:1 on
 * near-white, which is how this palette failed. Each value here was chosen for
 * contrast against `bg` (≥4.5:1 for text, ≥3:1 for the structural lines) rather
 * than for how close it sits to its dark sibling.
 */
const LIGHT: Tokens = {
  bg: '#F4EEF1',
  panel: '#FFFFFF',
  line: '#CBBFC6',
  line2: '#A99BA4',
  ink: '#2C2430',
  dim: '#6B5F66',
  accent: '#0B6E63', // deep teal — the accent has to survive on paper
  tool: '#1F4E8C',
  think: '#5B3FA8',
  thinkText: '#4A4560',
  thinkCrest: '#2C2430',
  thinkTrough: '#8B8090',
  ok: '#1F6B35',
  err: '#A3252F',
  warn: '#7A5300',
  userband: '#E7DEE3',
  kw: '#7B3FA0',
  str: '#2F6B33',
  num: '#8A4B1E',
  out: '#4F5566',
  onAccent: '#FFFFFF',
}

export type Theme = Tokens

export type ThemeMode = 'dark' | 'light'

/** The LIVE palette. Reassigned by `setThemeMode`; read at render time. */
export let theme: Theme = DARK

/** The mode in force — what `setThemeMode`/`/config` report. */
export let themeMode: ThemeMode = 'dark'

/** Swap the whole variant. Returns false when the mode is already in force. */
export function setThemeMode(mode: ThemeMode): boolean {
  if (mode === themeMode) return false
  themeMode = mode
  theme = mode === 'light' ? LIGHT : DARK
  return true
}

/** The two shipped variants, for a caller that needs to preview or diff them. */
export const THEME_VARIANTS = { dark: DARK, light: LIGHT } as const

/**
 * Restyle individual tokens on top of the live variant (the `/config` hooks and
 * the `theme` reconfigure patch).
 *
 * Only keys that exist and values that are six-digit hex: Ink throws on a colour
 * it cannot parse, and a bad string from a config file would take the whole frame
 * down rather than mis-colour one chip.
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

/**
 * The interface glyph set.
 *
 * Every entry is present in JetBrains Mono (checked by cmap in
 * `glyphs.test.ts`) and measures exactly one column, so a row's budget and its
 * drawn width agree. Names describe the ROLE, not the shape — that is what lets
 * a shape change without touching fifty call sites.
 */
export const glyph = {
  /** A turn's vertical spine. */
  rail: '┃',
  /** A tool's output, indented under its call. Was `⎿` (absent from monos). */
  toolOut: '│',
  /** An error marker on a system row. */
  cross: '✗',
  /** A completed step. */
  check: '✓',
  /** Reasoning / thinking marker. Was `✻` (absent). */
  think: '✶',
  /** The prompt caret and menu pointer. */
  caret: '❯',
  /** A running agent. Was `▮▮▮` (absent). */
  running: '█',
  /** Idle agent dot. */
  idle: '○',
  /** Done agent dot. */
  done: '●',
  /** Error agent dot. */
  failed: '✗',
  /** Branch indicator. Was `⑂` (absent from monos). */
  branch: '◆',
  /** Clock. Was `◷` (absent); `◔` is in the font and reads as a dial. */
  clock: '◔',
  /** Runtime stopwatch. A different quadrant from the clock, so the two read
   *  as distinct cells rather than the same glyph twice. */
  runtime: '◕',
  /** Reasoning effort. Was `⚡` — present in the font but emoji-presentation,
   *  so terminals draw it two cells wide in a colour emoji face. */
  reason: '◎',
  /** A list/shelf icon. Was `▤` (absent). */
  shelf: '≡',
  /** A cloud/remote icon. Was `☁` (absent). */
  cloud: '○',
  /** A sparkle/accent icon. Was `✨`/`✦` (absent). */
  spark: '✶',
  /** A continuation line under a user block. Was `↳` (absent). */
  cont: '→',
  /** Context meter fill and empty. */
  meterFull: '█',
  meterEmpty: '░',
  /** Expanded/collapsed arrows. */
  up: '↑',
  down: '↓',
} as const

export type Glyph = keyof typeof glyph
