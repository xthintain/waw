/**
 * Tool icons + category colours — the TUI mirror of the web app's
 * `web/src/lib/tool-catalog.ts` (`TOOL_CATEGORY_META`). Same categories, same
 * icon semantics; only the colour FORM differs (the web uses Tailwind classes,
 * the terminal needs truecolor hex), so this is the single place where the
 * mapping lives — never re-derive it in a component.
 *
 * Icon width warning: an emoji followed by U+FE0F measures 3 columns in
 * `strWidth` while the terminal paints 2, which silently skews every row
 * budget. So the set below is chosen to be NATIVELY 2 columns (FE0F dropped),
 * except `⌨️` / `☁️` which are only 1 column without it. `assertIconWidths()`
 * pins that invariant for the tests.
 */
import { strWidth } from '../lib/ea-width.js'

export interface ToolStyle {
  /** Natively 2-column emoji. */
  icon: string
  /** Truecolor hex, readable on the dark terminal background. */
  color: string
}

/** Category → icon + colour. Category key is `name.split('::')[0]`. */
const CATEGORY: Record<string, ToolStyle> = {
  workflow: { icon: '🛠', color: '#8b5cf6' }, // violet
  cmd: { icon: '⌨️', color: '#6366f1' }, // indigo
  fs: { icon: '🗂', color: '#10b981' }, // emerald
  shell: { icon: '💻', color: '#a8a29e' }, // stone
  sandbox: { icon: '🖥', color: '#22d3ee' }, // cyan
  plugin: { icon: '📦', color: '#f43f5e' }, // rose
  tool: { icon: '🧩', color: '#2dd4bf' }, // teal
  web: { icon: '🌐', color: '#fb923c' }, // orange
  session: { icon: '💬', color: '#60a5fa' }, // blue
  workspace: { icon: '📁', color: '#38bdf8' }, // sky
  code: { icon: '🗺', color: '#a3e635' }, // lime
  misc: { icon: '🔧', color: '#9ca3af' }, // gray
  ui: { icon: '🖼', color: '#e879f9' }, // fuchsia
  bdy: { icon: '☁️', color: '#38bdf8' }, // sky
}

/** Unmatched tools (and the "no idea" case) get the generic wrench. */
export const TOOL_FALLBACK: ToolStyle = CATEGORY.misc!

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
  return CATEGORY[key] ?? TOOL_FALLBACK
}

/** `icon + ' '` — what a tool row actually spends before the name. */
export const TOOL_ICON_WIDTH = 3

/**
 * Dev/test guard: every icon must be exactly 2 columns, or the row budgets that
 * use `TOOL_ICON_WIDTH` are wrong. Returns the offenders (empty ⇒ all good).
 */
export function assertIconWidths(): string[] {
  const bad: string[] = []
  for (const [k, v] of Object.entries(CATEGORY)) {
    if (strWidth(v.icon) !== 2) bad.push(`${k}: ${v.icon} = ${strWidth(v.icon)}`)
  }
  return bad
}
