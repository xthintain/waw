/**
 * Row windowing for fullscreen lists, measured in RENDERED lines.
 *
 * A list row is not always one line: a plugin server with an error, or a plugin
 * file with a failure reason, draws a second row underneath. Slicing by item
 * count therefore lets a window that looked like it fit push the footer off the
 * terminal. `heights` carries the measured line count of each item, and the
 * window is chosen so the selected item stays visible inside `budget` lines.
 */
export function windowRowRange(
  heights: readonly number[],
  cursorIndex: number,
  budget: number,
): { start: number; end: number } {
  const total = heights.length
  if (total === 0) return { start: 0, end: 0 }
  const maxLines = Math.max(1, budget)
  const cursor = Math.min(Math.max(cursorIndex, 0), total - 1)
  let start = cursor
  let used = heights[cursor]!
  // Context above the cursor takes at most the half of what is left after the
  // cursor itself; the rest stays below it.
  const aboveBudget = Math.max(0, Math.floor((maxLines - heights[cursor]!) / 2))
  let above = 0
  while (start > 0 && above + heights[start - 1]! <= aboveBudget) {
    start -= 1
    above += heights[start]!
  }
  used += above
  let end = cursor + 1
  while (end < total && used + heights[end]! <= maxLines) {
    used += heights[end]!
    end += 1
  }
  // Anything still unused goes to rows above, so a short list is not pinned to
  // the bottom of a tall panel.
  while (start > 0 && used + heights[start - 1]! <= maxLines) {
    start -= 1
    used += heights[start]!
  }
  return { start, end }
}
