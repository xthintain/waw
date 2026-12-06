/**
 * The slash module — everything `/command` needs lives here: the registry, input
 * parsing, palette filtering, the completion target, and the key contract the
 * palette surface obeys. The reducer owns STATE; this module owns the RULES, and
 * is pure (no React, no state) so the whole feature is trivially testable.
 *
 * The one rule worth calling out: matching looks at the NAME part of the line
 * only. `/reasoning high` therefore keeps showing `reasoning` while the argument
 * is typed, and picking it hands the argument to the handler — instead of the
 * whole line failing to match anything and silently doing nothing.
 */
import type { AppAction } from '../ui-state/types.js'
import type { KeyEvent } from '../input/key-event.js'
import { commands, filterCommands } from './commands.js'
import type { Command } from './commands.js'

export type { Command }
export { commands, filterCommands }

export interface ParsedSlash {
  /** Command name without the leading slash, lower-cased. */
  name: string
  /** Everything after the first whitespace, trimmed (`high` in `/reasoning high`). */
  arg: string
  /** True when an argument slot was opened (a space was typed). */
  hasArg: boolean
}

/** Parse `/name arg…` — null when the line is not a slash command. */
export function parseSlash(input: string): ParsedSlash | null {
  if (!input.startsWith('/')) return null
  const m = /^([a-z-]*)(?:\s+([\s\S]*))?$/i.exec(input.slice(1))
  if (!m) return null
  return {
    name: (m[1] ?? '').toLowerCase(),
    arg: (m[2] ?? '').trim(),
    hasArg: m[2] !== undefined,
  }
}

/** The palette list for a typed line (name-part matching, args ignored). */
export function filterSlash(input: string): Command[] {
  const p = parseSlash(input)
  return p ? filterCommands(p.name) : commands
}

/**
 * The command the palette must act on: the typed name when it names a command,
 * otherwise the cursor row. (Typing the full name + an argument must not depend
 * on where the cursor happens to sit in a filtered list.)
 */
export function slashTarget(input: string, cursor: number): Command | undefined {
  const list = filterSlash(input)
  const p = parseSlash(input)
  if (p?.name) {
    const exact = list.find((c) => c.name === p.name)
    if (exact) return exact
  }
  const sel = Math.min(Math.max(cursor, 0), Math.max(list.length - 1, 0))
  return list[sel]
}

/** Tab completion: the selected command, ready for an argument (`/reasoning `). */
export function completeSlash(input: string, cursor: number): string | null {
  const target = slashTarget(input, cursor)
  return target ? `/${target.name} ` : null
}

/**
 * The slash palette's key contract, declared HERE so the surface (input/keys.ts)
 * and its rules can never drift apart.
 */
export const SLASH_KEYS = {
  /** Complete the selected command into the input without running it. */
  complete: 'tab',
  /** Run the selected command (with its argument). */
  pick: 'return',
  /** Leave the palette without running anything. */
  close: 'escape',
} as const

/** Map a palette key to its slash action, or null when the key isn't ours. */
export function slashKeyActions(k: KeyEvent): AppAction[] | null {
  if (k.tab) return [{ type: 'paletteComplete' }]
  return null
}
