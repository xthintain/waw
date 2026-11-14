/**
 * Guidance coverage for the built-in tools, as the settings screen audits it.
 *
 * A tool definition has two halves — what it is (`description`) and when to
 * reach for it (`usage`). Only the second half tells the model how to choose,
 * so a tool without one is not a broken tool but an undocumented one: it is
 * still callable, yet the model has to guess. This module only counts and
 * orders; the panel decides how to draw the rows.
 */
export type ToolGuidanceRow = {
  name: string
  category: string
  /** One-line summary, shown when the tool has no guidance to show instead. */
  summary: string
  /** The note the model will see — the user's edit when there is one. */
  usage: string
  /** The definition's own note, present only while `usage` is a user edit. */
  usageDefault?: string
  /** True when `usage` comes from the host's `tool-guidance.json`. */
  overridden?: boolean
}

export type GuidanceCoverage = {
  total: number
  withGuidance: number
  missing: ToolGuidanceRow[]
}

export function guidanceCoverage(rows: readonly ToolGuidanceRow[]): GuidanceCoverage {
  const missing = rows.filter((row) => !row.usage.trim())
  return {
    total: rows.length,
    withGuidance: rows.length - missing.length,
    missing,
  }
}

/**
 * Missing guidance first, then by tool name.
 *
 * The gaps are what the reader came for; keeping the complete list in
 * alphabetical order behind a toggle makes the same list useful on the second
 * visit, when nothing is missing.
 */
export function orderGuidance(rows: readonly ToolGuidanceRow[]): ToolGuidanceRow[] {
  return [...rows].sort((a, b) => {
    const gapA = a.usage.trim() ? 1 : 0
    const gapB = b.usage.trim() ? 1 : 0
    if (gapA !== gapB) return gapA - gapB
    return a.name.localeCompare(b.name)
  })
}

/** True when the draft says something the saved note does not. */
export function draftDirty(draft: string, saved: string): boolean {
  // The host trims on save, so trailing whitespace is not a change worth saving.
  return draft.trim() !== saved.trim()
}

/** Polish needs words to work on. */
export function canPolish(draft: string): boolean {
  return draft.trim().length > 0
}

/**
 * Whether the row being edited survived the panel's filters.
 *
 * Saving a gap note takes that row out of the gaps-only list, so the panel
 * asks this instead of assuming the editor is on screen — a draft must never
 * disappear silently.
 */
export function isEditingVisible(name: string | null, rows: readonly { name: string }[]): boolean {
  if (!name) return true
  return rows.some((row) => row.name === name)
}

/** How many built-in tools carry a user-written note (the panel's header count). */
export function guidanceOverrideCount(rows: readonly { overridden?: boolean }[]): number {
  return rows.filter((row) => row.overridden === true).length
}
