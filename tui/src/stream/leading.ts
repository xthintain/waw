/**
 * Body leading (行距) for the stream.
 *
 * A terminal row is the atomic unit of vertical space, so leading cannot be
 * fractional: the ONLY way to open up the body is to insert whole blank rows.
 * The two useful policies are therefore:
 *
 *   1   — markdown's own blank lines only. Everything inside a paragraph (its
 *         wrapped rows, each list item, each `label: value` line) is tight.
 *   1.5 — one blank row after every LOGICAL line (a paragraph is one logical
 *         line no matter how many rows it wraps into, so its wrapped rows stay
 *         tight — you cannot put half a row between them). Effective leading
 *         lands between 1.3x (long wrapped prose) and 2x (one-row lines).
 *   2   — one blank row after every RENDERED ROW, wrapped rows included. This is
 *         true double spacing: the body shows half as many text rows.
 *
 * Both the renderer and the row budget call `annotate()` with this value, so a
 * gap can never be drawn without being charged (or the reverse).
 */
export type Leading = 1 | 1.5 | 2

const VALID: readonly Leading[] = [1, 1.5, 2]

function fromEnv(v: string | undefined): Leading | null {
  const n = Number(v)
  return VALID.includes(n as Leading) ? (n as Leading) : null
}

/**
 * Effective leading. `WAW_TUI_LEADING=1|1.5|2` is a debug escape hatch for trying a
 * value without a rebuild; the default is the shipped choice.
 *
 * Mutable so `/config` can change it: the renderer and the row budget both read it
 * while drawing, so the next frame uses the new value.
 */
export let STREAM_LEADING: Leading = fromEnv(process.env.WAW_TUI_LEADING) ?? 1.5

/** Change the body's leading, ignoring anything that is not 1, 1.5 or 2. */
export function setLeading(l: unknown): boolean {
  if (!VALID.includes(l as Leading)) return false
  STREAM_LEADING = l as Leading
  return true
}

/** Whether gaps are inserted at all (1 is a no-op path, kept for clarity). */
export function leadingEnabled(l: Leading): boolean {
  return l !== 1
}
