/**
 * The `/config` panel's columns.
 *
 * A terminal has no layout engine: what is drawn is exactly what the string says. So
 * "make the columns line up" cannot be a matter of counting spaces in a template — a
 * longer endpoint would push everything sideways. Every row is therefore placed by
 * these four fixed starts, and the tests assert them.
 *
 * The two column systems, from the frame's left edge:
 *
 *   col 2    cursor + group heads          col 4    labels
 *   col 18   values (‹ … › or plain)       col 30   the right column (note, env, · was)
 *
 *   provider rows: col 6 marker (●/○)      col 8 / 18 / 38 / 58   id · endpoint · wire · model
 *
 * Kept apart from the component so both the renderer and its tests read one source —
 * the rule the tool row follows for the same reason.
 */
import { strWidth } from '../lib/ea-width.js'

/**
 * Where each column starts (0-based, from the frame's left edge).
 *
 * The provider columns are DERIVED from the widest value the picker can show, not
 * picked by eye: `DeepSeek Chat` is 13 columns of provider name, and a fixed
 * `providerHost` of 18 left it only 10 — so the name overran the column, the host's
 * pad computed to zero, and the row rendered as `DeepSeek Chatapi.deepseek.com`. A
 * column that cannot hold its content is not a column, so the widths below are the
 * ones the data actually needs and `panelColumnsFor` recomputes them when a list is
 * wider than the defaults.
 */
export interface PanelColumns {
  cursor: number
  label: number
  value: number
  right: number
  marker: number
  providerId: number
  providerHost: number
  providerWire: number
  providerModel: number
}

/** The widest provider name / host / wire format the shipped preset list contains. */
const DEFAULT_WIDTHS = { id: 16, host: 24, wire: 19 }

export function panelColumns(widths = DEFAULT_WIDTHS): PanelColumns {
  const marker = 6
  const id = marker + 2
  const host = id + widths.id + 2
  const wire = host + widths.host + 2
  const model = wire + widths.wire + 2
  return {
    cursor: 2,
    label: 4,
    value: 18,
    right: 30,
    marker,
    providerId: id,
    providerHost: host,
    providerWire: wire,
    providerModel: model,
  }
}

/** The defaults, for the shipped presets. */
export const COLS = panelColumns()

/** Column starts that FIT these cells — used when a provider list is wider than the defaults. */
export function panelColumnsFor(rows: readonly string[][]): PanelColumns {
  const w = (i: number) => Math.max(0, ...rows.map((r) => strWidth(r[i] ?? '')))
  return panelColumns({
    id: Math.max(DEFAULT_WIDTHS.id, w(0)),
    host: Math.max(DEFAULT_WIDTHS.host, w(1)),
    wire: Math.max(DEFAULT_WIDTHS.wire, w(2)),
  })
}

/**
 * Place `text` so it STARTS at column `col`.
 *
 * Measured in display columns, not code units: a CJK label is two columns wide, and
 * padding by `length` would put everything after it one column out.
 */
export function at(col: number, text: string, from = 0): string {
  const pad = Math.max(0, col - from - strWidth(text))
  return text + ' '.repeat(pad)
}

/** One label/value row: the label at `COLS.label`, the value at `COLS.value`. */
export function row(label: string, value: string): string {
  return ' '.repeat(COLS.label) + at(COLS.value, label, COLS.label) + value
}

/**
 * One label/value row with something in the right column.
 *
 * The right column is for the EXCEPTION — where a value came from, or why a row is
 * pending — so a row without one is not padded out to it. Blank right columns are how
 * the eye finds the ones that matter.
 */
export function rowWithRight(label: string, value: string, right: string): string {
  const left = ' '.repeat(COLS.label) + at(COLS.value, label, COLS.label) + value
  const pad = Math.max(1, COLS.right - strWidth(left))
  return left + ' '.repeat(pad) + right
}

/**
 * One provider row: marker, id, endpoint, wire format, model — each cell padded to
 * its column.
 *
 * Cells are laid out by WALKING the columns rather than by offsetting from the row's
 * start: each cell's pad is computed from where the previous cell actually ENDED, so a
 * cell wider than its slot pushes the next column along instead of corrupting every
 * column after it. That is the property the tests assert.
 */
export function providerRow(
  cells: { marker: string; id: string; host: string; wire: string; model: string },
  after = '',
): string {
  // Placed by an explicit cursor in display COLUMNS. No nested strings and no
  // callbacks: a row returned from here is ONE string, because Ink drops the padding
  // between sibling/nested <Text> nodes (measured: `A     B` inside one Text survives,
  // split across two spans it does not) and a table line whose padding can be eaten is
  // not a table. Colour therefore rides on the whole row, not on its cells.
  const cells4: Array<[string, number]> = [
    [cells.id, COLS.providerId],
    [cells.host, COLS.providerHost],
    [cells.wire, COLS.providerWire],
    [cells.model, COLS.providerModel],
  ]
  let out = ' '.repeat(COLS.marker) + cells.marker
  let pos = COLS.marker + strWidth(cells.marker)
  // Trailing empty cells are not walked to their columns. Their padding is
  // invisible, but a row that then hits the terminal edge truncates that run of
  // spaces into a stray `…` after the last real word (`● default      …`).
  let end = cells4.length - 1
  while (end >= 0 && cells4[end]![0] === '') end -= 1
  for (const [text, col] of cells4.slice(0, end + 1)) {
    // The gap is what is LEFT, and zero is legitimate: when a cell already sits on its
    // column the next one follows immediately. Forcing a minimum of one space pushed
    // every later column a place to the right (measured: the host column at 19).
    const pad = Math.max(0, col - pos)
    if (text) {
      out += ' '.repeat(pad) + text
      pos += pad + strWidth(text)
    } else {
      // An empty cell still advances the cursor to its column: skipping it would leave
      // `pos` behind and pad the next filled cell from the wrong place.
      out += ' '.repeat(pad)
      pos += pad
    }
  }
  return after ? out + '  ' + after : out
}

/**
 * One `/model` row: marker, model id, then the source label where it belongs.
 *
 * The id is laid out by WALKING from the marker, not by `at(COLS.value - 2, …)`: model
 * ids are routinely longer than the slot (`deepseek-ai/DeepSeek-V4.1-Flash` is 31 columns
 * against a 16-column value column), `at` cannot truncate, and its pad therefore clamped
 * to zero — which fused the two cells into one word in a real terminal:
 *
 *     ○deepseek-ai/DeepSeek-V4.1-Flashendpoint
 *
 * Overrun is allowed, collision is not: a long id pushes the source label along, and a
 * row with no label (`in force`) gets no padding after it.
 */
export function modelRow(cells: { mark: string; id: string; source: string }): string {
  const head = ' '.repeat(COLS.marker) + cells.mark
  const label = cells.source === 'in force' ? '' : cells.source
  if (!label) return head + cells.id
  // The label starts at `COLS.value` — or one space past the id when the id already
  // overran it. Overrun is allowed, collision is not, and the floor of one space is what
  // keeps two cells from reading as one word.
  const end = COLS.marker + strWidth(cells.mark) + strWidth(cells.id)
  const pad = Math.max(1, COLS.value - end)
  return head + cells.id + ' '.repeat(pad) + label
}
