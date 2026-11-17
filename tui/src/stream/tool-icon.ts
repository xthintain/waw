/**
 * Tool icons + category colours — the TUI mirror of the web app's
 * `web/src/lib/tool-catalog.ts` (`TOOL_CATEGORY_META`). Same categories, same
 * icon semantics; only the colour FORM differs (the web uses Tailwind classes,
 * the terminal needs truecolor hex), so this is the single place where the
 * mapping lives — never re-derive it in a component.
 *
 * ICONS ARE TEXT, NOT EMOJI. The set used to be emoji, and a glyph the terminal's
 * font stack lacks is drawn by a FALLBACK face — FreeSerif, Adwaita, a CJK font —
 * at its own weight, height and baseline. One row then reads as several
 * typefaces at once, which is exactly the "hard to read" report. Emoji are a
 * width hazard too: `strWidth` counts an emoji + U+FE0F as 3 columns while the
 * terminal paints 2.
 *
 * So the icons are characters a monospaced font ships: one column each, all in
 * JetBrains Mono's cmap (asserted in `glyphs.test.ts`), with the category carried
 * by colour plus a distinct shape. A font missing one degrades to a single-cell
 * box instead of reflowing the row.
 */
import { strWidth } from '../lib/ea-width.js'
import { theme, type Theme } from '../theme.js'

export interface ToolStyle {
  /** One column, present in common programming monos. */
  icon: string
  /** Truecolor hex, resolved from the LIVE palette so both variants are covered. */
  color: string
}

/**
 * Category → icon + colour token. Category key is `name.split('::')[0]`.
 *
 * The token, not the hex: the palette is swapped at runtime (dark/light), so a
 * colour captured at module load would pin every tool row to the boot variant.
 */
const CATEGORY: Record<string, { icon: string; token: keyof Theme }> = {
  workflow: { icon: '◆', token: 'kw' }, // violet
  cmd: { icon: '□', token: 'tool' }, // indigo/blue
  fs: { icon: '◆', token: 'ok' }, // emerald
  shell: { icon: '§', token: 'dim' }, // stone
  sandbox: { icon: '□', token: 'tool' }, // cyan
  plugin: { icon: '≡', token: 'err' }, // rose
  tool: { icon: '●', token: 'accent' }, // teal
  web: { icon: '→', token: 'warn' }, // orange
  session: { icon: '§', token: 'tool' }, // blue
  workspace: { icon: '■', token: 'tool' }, // sky
  code: { icon: '□', token: 'str' }, // lime
  misc: { icon: '·', token: 'dim' }, // gray
  ui: { icon: '◇', token: 'think' }, // fuchsia → violet
  bdy: { icon: '○', token: 'tool' }, // sky
}

/** Unmatched tools (and the "no idea" case) get the generic dot. */
const FALLBACK_KEY = 'misc'

/** Legacy names whose category prefix differs from their meaning. */
const ALIAS: Record<string, string> = {
  bash: 'shell',
  run_command: 'shell',
  websearch: 'web',
  grep: 'code',
}

export function toolStyle(name: string): ToolStyle {
  const head = name.split('::')[0] ?? ''
  const key = ALIAS[name] ?? ALIAS[head] ?? head
  const style = CATEGORY[key] ?? CATEGORY[FALLBACK_KEY]!
  return { icon: style.icon, color: theme[style.token] }
}

/** What a tool row actually spends before the name: one icon column + a space. */
export const TOOL_ICON_WIDTH = 2

/**
 * Dev/test guard: every icon must be exactly ONE column, or the row budgets that
 * use `TOOL_ICON_WIDTH` are wrong. Returns the offenders (empty ⇒ all good).
 */
export function assertIconWidths(): string[] {
  const bad: string[] = []
  for (const [k, v] of Object.entries(CATEGORY)) {
    if (strWidth(v.icon) !== 1) bad.push(`${k}: ${v.icon} = ${strWidth(v.icon)}`)
  }
  return bad
}

/** Every icon in the set — what `glyphs.test.ts` checks against the font. */
export const TOOL_ICONS: readonly string[] = Object.values(CATEGORY).map((v) => v.icon)
