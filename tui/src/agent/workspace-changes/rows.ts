/**
 * Snapshot measurement → the ledger's rows.
 *
 * Kept apart from both backends because the rule must be the same whether the
 * counts came from git's numstat, a local stat pass or a remote script: a new
 * file adds all its lines, a deleted file removes all of them, and a modified
 * file moves by the NET line delta (the same convention the per-call pass uses).
 * A file whose line count cannot be measured stays `unknown` — it is still a
 * changed file, it just does not claim a number.
 */
import type { FileEditDelta } from '../file-edit-ledger.js'

/**
 * What one side of a comparison is:
 * - a number: measured;
 * - `missing`: the file does not exist on this side;
 * - `unknown`: it exists (or the compare cannot tell) but has no measurement.
 */
export type LineMeasure = { lines: number } | 'missing' | 'unknown'

export function rowFor(
  path: string,
  before: LineMeasure,
  after: LineMeasure,
): FileEditDelta | null {
  if (before === 'missing' && after === 'missing') return null
  // Added: no line count means the file is there but unmeasured.
  if (before === 'missing') {
    return typeof after === 'object'
      ? { path, added: after.lines, removed: 0 }
      : { path, added: 0, removed: 0, unknown: true }
  }
  // Deleted: the count is what the file had when the run began.
  if (after === 'missing') {
    return typeof before === 'object'
      ? { path, added: 0, removed: before.lines }
      : { path, added: 0, removed: 0, unknown: true }
  }
  if (typeof before !== 'object' || typeof after !== 'object') {
    return { path, added: 0, removed: 0, unknown: true }
  }
  const added = Math.max(0, after.lines - before.lines)
  const removed = Math.max(0, before.lines - after.lines)
  // A rewrite that keeps its line count is still a change; the row says ±0 so
  // the file appears instead of vanishing from the list.
  return { path, added, removed }
}

/**
 * How many rows a run will show before folding the rest into one line.
 *
 * A snapshot can see thousands of files at once (an install, a codegen pass).
 * A list that long is not a summary any more, so the tail is acknowledged
 * rather than dropped: "changed" stays true, the per-file numbers stop.
 */
export const MAX_SNAPSHOT_ROWS = 1000

export function capRows(rows: readonly FileEditDelta[], max = MAX_SNAPSHOT_ROWS): FileEditDelta[] {
  const sorted = [...rows].sort((a, b) => a.path.localeCompare(b.path))
  if (sorted.length <= max) return sorted
  const rest = sorted.length - max
  return [
    ...sorted.slice(0, max),
    { path: `…其余 ${rest} 个文件未逐条列出`, added: 0, removed: 0, unknown: true },
  ]
}
