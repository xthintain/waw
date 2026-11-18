/**
 * Turn a terminal click into the block under the pointer.
 *
 * The mouse reports a CELL in terminal coordinates (`ESC[<0;x;yM`, 1-based).
 * The transcript owns a rectangle inside the frame: below the header, inside the
 * band's border, right of any docked panes. Anything outside it is not a click on
 * a block — a click on a pane must not expand a transcript row behind it.
 *
 * Which BLOCK a row belongs to comes from `FitResult.rowOwners`, produced by the
 * same heights the row budget used. Nothing here re-derives row counts: that is
 * how a click ends up on the block above the one pointed at.
 */
import type { Click } from '../lib/mouse.js'

export interface BandGeometry {
  /** Terminal row of the band's FIRST content row (1-based). */
  firstRow: number
  /** Terminal column where the center column's content begins (1-based). */
  firstCol: number
  /** Width of the center column, in cells (the band's content area). */
  columns: number
  /** Rows of block content drawn in the band (the budget it was given). */
  rows: number
}

/**
 * The block under a click, as an index into the FULL transcript, or null.
 *
 * `rowOwners` is `FitResult.rowOwners` (one entry per drawn row, holding the
 * local block index) and `firstIndex` is where that window starts.
 */
export function blockAtClick(
  click: Click,
  geom: BandGeometry,
  rowOwners: readonly number[],
  firstIndex: number,
): number | null {
  const row = click.y - geom.firstRow
  const col = click.x - geom.firstCol
  if (row < 0 || row >= geom.rows) return null
  if (col < 0 || col >= geom.columns) return null
  const local = rowOwners[row]
  if (local === undefined) return null
  return firstIndex + local
}

/**
 * The band's geometry, from what the App already computes.
 *
 * `headerRows` is the topbar's height, `railCols` the activity bar plus its gap
 * (drawn only when a pane is docked), and `leftPaneCols` the columns every
 * left-docked pane occupies INCLUDING the gap after it — the same sum `Panes`
 * lays out. The band's border costs one row and one column on each side.
 */
export function bandGeometry({
  headerRows,
  railCols,
  leftPaneCols,
  centerColumns,
  rows,
}: {
  headerRows: number
  railCols: number
  leftPaneCols: number
  /** `planPanes().centerColumns` — includes the band's two border columns. */
  centerColumns: number
  /** Content rows the budget gave the band (its `tail`). */
  rows: number
}): BandGeometry {
  return {
    firstRow: headerRows + 2, // header rows, then the band's top border
    firstCol: 1 + railCols + leftPaneCols + 1, // left border, rail, panes, padding
    columns: Math.max(0, centerColumns - 2), // the border's two columns
    rows,
  }
}
