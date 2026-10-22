/**
 * Width arithmetic for the docked layout.
 *
 * The bug this exists for: `columns` from `useTerminalSize()` is the WHOLE
 * terminal, and it was handed to the center column's content — the stream, its
 * row budget, the welcome card — while the center is only one column of a row
 * that also holds docked panes. So with a right-docked pane the body laid itself
 * out at the full width and Ink painted it over the pane: the user's message
 * right-aligned into the pane's header row, `┌ 说明` rules crossing the pane
 * border, and the welcome card's own frame overlapping the pane's text.
 *
 * The numbers live here, apart from the JSX, for the same reason `planTopbar` and
 * `frame-budget` keep theirs: the renderer and the budget must be checked against
 * one source, and a width that one of them computes differently is exactly how a
 * frame overflows.
 *
 * `centerColumns` is deliberately in the SAME unit `columns` has always been —
 * the bordered band's width, including the outer frame's two columns. That is
 * what `Stream.tsx`'s `BODY_CHROME_COLS = 8` subtracts. So the no-pane case
 * returns `columns` unchanged and every existing width-dependent path is
 * byte-identical to what it did before panes were in the picture.
 */
import type { LayoutState, PaneId } from '../isolated/layout-model.js'

/**
 * A docked pane's width when the layout does not say.
 *
 * Wide enough for `●shell::exec  description… [loaded]` to read as a row rather
 * than a column of fragments, narrow enough that the transcript keeps the
 * majority of the screen — the transcript is the primary surface.
 */
export const PANE_DEFAULT_COLS = 42

/** Below this a pane cannot show a tool row without eating its own name. */
export const PANE_MIN_COLS = 24

/** The center may not be squeezed below this while panes are present. */
export const MIN_CENTER_COLS = 24

/** Activity bar (1) + the space after it (1), drawn only when a pane is docked. */
const RAIL_COLS = 2

/** Every docked pane costs its width plus the 1-column gap around it. */
const PANE_GAP_COLS = 1

export interface PanePlan {
  /**
   * Width the CENTER column's content may use — same unit as `app.tsx`'s
   * `columns`, i.e. including the outer frame's 2 border columns.
   */
  centerColumns: number
  /** Width of each docked pane's content box, by pane id. */
  paneColumns: Record<PaneId, number>
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/**
 * Split `columns` between the docked panes and the center.
 *
 * Degradation direction: **the center wins, then the panes go.** Panes give
 * columns one at a time (the widest first, none below `PANE_MIN_COLS`) until the
 * center has `MIN_CENTER_COLS`; if even every pane at its floor cannot leave the
 * center that much, the panes are SHED — `paneColumns` comes back empty and the
 * transcript takes the whole row. That is the `Panes` contract too: no width in
 * the plan means the pane is not drawn, so the shed reaches the screen instead of
 * a pane squeezing itself into a column it was never given.
 *
 * Rationale: at 40 columns a 24-column pane plus its rail and gap leaves 13 for
 * the transcript, which is not a transcript. A transcript laid out past its
 * column paints over another component — the failure with no recovery — whereas a
 * shed pane is a pane the user can get back by widening the terminal.
 */
export function planPanes(columns: number, layout: LayoutState): PanePlan {
  // Only the side panes: `edge: 'bottom'` is a separate ROW under the center, so
  // it takes no columns from it. (Its vertical analogue — rows the tail budget
  // does not deduct — is a known gap, not something to fold in here.)
  const panes = layout.panes.filter((p) => p.edge === 'left' || p.edge === 'right')
  if (panes.length === 0) return { centerColumns: columns, paneColumns: {} }

  const cost = RAIL_COLS + panes.length * PANE_GAP_COLS
  // Shed before dividing: the floors alone must fit, or there is nothing to
  // divide. (Also the degenerate widths — a 1-column row cannot hold a rail.)
  if (columns - cost - panes.length * PANE_MIN_COLS < MIN_CENTER_COLS) {
    return { centerColumns: Math.max(1, columns), paneColumns: {} }
  }

  // A single pane may not take more than half the terminal, so a wide screen does
  // not become a pane with a transcript beside it. The cap never sinks below the
  // default, or a hand-set 42 would be silently overridden at 70 columns.
  const maxPane = Math.max(PANE_DEFAULT_COLS, Math.floor(columns / 2))
  const widths = panes.map((p) => clamp(p.width ?? PANE_DEFAULT_COLS, PANE_MIN_COLS, maxPane))
  // Give the center its floor one column at a time, taken from the widest pane
  // so a deliberately wide pane stays the wider one. It terminates: the shed
  // check above guaranteed the all-at-floor state already fits.
  let spent = cost + widths.reduce((a, w) => a + w, 0)
  while (spent > columns - MIN_CENTER_COLS) {
    let widest = -1
    for (let i = 0; i < widths.length; i++) {
      if (widths[i]! > PANE_MIN_COLS && (widest < 0 || widths[i]! > widths[widest]!)) widest = i
    }
    if (widest < 0) break
    widths[widest]!--
    spent--
  }
  const paneColumns: Record<PaneId, number> = {}
  panes.forEach((p, i) => {
    paneColumns[p.id] = widths[i]!
  })
  return { centerColumns: Math.max(1, columns - spent), paneColumns }
}
