/**
 * Which header UI fits at the current width — the SINGLE source both the header
 * (what to draw) and the App (how many rows to reserve) read, so they can never
 * disagree about the header's height.
 *
 * The header is ONE table-like status row: `a │ b │ c …`, the agent-state pill
 * anchored at the far right. The menu labels are NOT part of it: they are noise
 * at rest, so they render only while the menu bar is focused (ctrl+m) or a
 * submenu is open — the slash commands cover the rest.
 *
 * The plan produces the cells' EXACT text and measures that (never a hand-tuned
 * width table): a plan that thinks a row is 110 columns while Ink lays out 128
 * is how cells end up chopped. The clock/runtime cells use fixed-width
 * placeholders (`hh:mm:ss`) so the live values occupy identical widths.
 *
 * Degradation is "drop from the right": when the terminal narrows, the last chip
 * goes first, then the next, then branch/runtime/clock, until the row has
 * nothing left and disappears entirely. There is no minimum-width error state:
 * the UI thins out instead of refusing to draw.
 */
import { strWidth } from '../lib/ea-width.js'
import { glyph } from '../theme.js'
import { fitFromLeft } from '../lib/fit-left.js'
import { fmtCount, pct, shortModel } from '../lib/format.js'
import { menus } from './menu.js'
import type { AppState } from '../ui-state/reducer.js'
import type { AgentState } from '../ui-state/model.js'

/** `paddingX={1}` on the header row. */
const ROW_PAD = 2
/** One ` │ ` separator between cells. */
export const CELL_SEP = ' │ '
const SEP_W = strWidth(CELL_SEP)
/** Breathing room between the left group and the right-anchored state pill. */
const MIN_SPACER = 2

export type CellKey = 'clock' | 'runtime' | 'branch' | (string & {})

export interface TopbarCell {
  key: CellKey
  /** The exact rendered text — `strWidth(text)` is the row-budget truth. */
  text: string
}

export interface TopbarPlan {
  /** Status-row cells, left→right, already width-fitted. */
  cells: TopbarCell[]
  /** The agent-state pill's text, or null when it does not fit / is hidden. */
  state: string | null
  /** Rows the header occupies, submenu included. */
  rows: number
}

const PILL_TEXT: Record<AgentState, string> = {
  idle: '○ idle',
  run: '███ running',
  done: '✓ done',
  err: '✗ error',
}

const LEFT_ORDER: CellKey[] = ['clock', 'runtime', 'branch']

/** The gauge inside the ctx cell: 10 cells of ▓/░. */
const GAUGE_CELLS = 10

/**
 * `used/cap` plus the fill gauge — the number says how much, the bar says how
 * close to the ceiling at a glance.
 *
 * A configured `contextTokens` is the denominator; without one the chip still
 * reports what is IN use (quoted from the docs: “缺省只显示用量”), because the
 * interesting fact at rest is the conversation's size, not the window's.
 */
function ctxCellText(m: AppState['metrics']): string {
  const used = Number.isFinite(m.ctxUsed) ? Math.max(0, m.ctxUsed) : 0
  const cap = Number.isFinite(m.ctxCap) ? Math.max(0, m.ctxCap) : 0
  const filled = cap > 0 ? Math.round((pct(used, cap) / 100) * GAUGE_CELLS) : 0
  const bar = `${'▓'.repeat(filled)}${'░'.repeat(GAUGE_CELLS - filled)}`
  return cap > 0 ? `≡ ${fmtCount(used)}/${fmtCount(cap)} ${bar}` : `≡ ${fmtCount(used)} ${bar}`
}

/**
 * Below this the header row is gone entirely — the last thinning step. A clock
 * alone on a 25-column terminal is not information, it is debris, and the body
 * needs every row it can get.
 */
const HEADER_MIN_COLUMNS = 40

/** Exact text of one cell (clock/runtime are fixed-width placeholders). */
function cellText(key: CellKey, s: AppState): string {
  const m = s.metrics
  switch (key) {
    case 'clock':
      return `${glyph.clock} 00:00:00`
    case 'runtime':
      return `${glyph.runtime} 00:00:00`
    case 'branch':
      return `${glyph.branch} ${m.branch} ${m.dirty ? glyph.done : glyph.idle}`
    case 'model':
      return `◇ ${shortModel(m.model)}`
    case 'reasoning':
      return `${glyph.reason} ${m.reasoning}`
    case 'ctx':
      return ctxCellText(m)
    case 'compact':
      return `↓ @${m.compactAt}%`
    case 'mm':
      return `◉ mm ${m.mm ? 'yes' : 'no'}`
    default:
      return ''
  }
}

/**
 * Plan the header for `columns`. A missing size (pipe / harness) plans
 * everything: nothing is known, and guessing would hide the UI from non-TTYs.
 */
export function planTopbar(columns: number | undefined, state: AppState): TopbarPlan {
  const menuIdx = state.menu.active
  const submenu = state.menu.open && menuIdx !== null ? (menus[menuIdx]?.items.length ?? 0) : 0

  // Menu mode: the labels + submenu REPLACE the status row while in use.
  if (menuIdx !== null) return { cells: [], state: null, rows: 1 + submenu }

  const pill = PILL_TEXT[state.agentState]
  const all = [...LEFT_ORDER, ...state.chipOrder].map((key) => ({
    key,
    text: cellText(key, state),
  }))

  if (columns === undefined) return { cells: all, state: pill, rows: 1 }
  if (columns < HEADER_MIN_COLUMNS) return { cells: [], state: null, rows: 0 }

  const budget = columns - ROW_PAD - MIN_SPACER - strWidth(pill)
  const cells = fitFromLeft(all, (c) => strWidth(c.text) + SEP_W, 0, budget)
  // The pill is the row's right anchor, but on a terminal too narrow for any
  // cell it goes too — the row vanishes rather than drawing a lone badge.
  return { cells, state: cells.length > 0 ? pill : null, rows: cells.length > 0 ? 1 : 0 }
}
