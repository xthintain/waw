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
  /** Empty when the definition carries no usage note. */
  usage: string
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
