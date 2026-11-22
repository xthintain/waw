/**
 * Height arithmetic for the pinned chrome.
 *
 * The App's frame budget lived inline in `app.tsx` as a chain of literals
 * (`topbarRows + 2 + 2 + (palette ? 9 : 0)`), and it had drifted from what the
 * footer actually draws: an open approval gate added rows the budget never
 * counted, so the gate and the input row were pushed past the bottom of the
 * frame. On a real terminal the gate spilled below the status bar and its key
 * hints were never painted — on the one prompt that guards a destructive
 * command.
 *
 * The numbers live here, apart from the JSX, so the budget and the render can be
 * checked against each other — the same reason `planTopbar` owns the header's
 * height rather than leaving it to the header's own component.
 */
import type { HitlData } from '../ui-state/model.js'

export interface FrameInputs {
  /** Rows the header occupies, from `planTopbar` (may be 0 on a tiny terminal). */
  headerRows: number
  /** The slash/file dropdown is open. */
  palette: boolean
  /**
   * Rows the palette ACTUALLY draws, when the terminal is too short for the
   * full dropdown. The App caps it to what is left; the budget must charge the
   * same number or the input row is pushed off the bottom.
   */
  paletteRows?: number
  /** A pending approval gate, or null. */
  hitl: Pick<HitlData, 'prompt'> | null
}

/** Rows the palette dropdown occupies when open (its chrome + a few entries). */
export const PALETTE_ROWS = 9

/** Rows an approval gate draws: the prompt lines and the key-hint line. */
export function hitlRows(hitl: Pick<HitlData, 'prompt'> | null): number {
  if (!hitl) return 0
  // The prompt may carry the command on its own lines, so count them rather than
  // assuming one row; the hint line is always drawn under it.
  const promptRows = Math.max(1, hitl.prompt.split('\n').length)
  return promptRows + 1
}

/**
 * Header + status bar + input, plus whatever else is open. This is the minimum
 * the frame must hold before the body gets a single row.
 */
export function pinnedRows({ headerRows, palette, paletteRows, hitl }: FrameInputs): number {
  const base = headerRows + 2 // status bar + input
  return base + (palette ? (paletteRows ?? PALETTE_ROWS) : 0) + hitlRows(hitl)
}

/**
 * What the body band must give up: the pinned rows plus the body frame's two
 * border rows. The borders are structural — they ARE the air between the body
 * and the chrome, replacing the old 1-row gutters — which is why they are
 * counted here rather than left to the body component.
 */
export function styledPinnedRows(inputs: FrameInputs): number {
  return pinnedRows(inputs) + 2
}
