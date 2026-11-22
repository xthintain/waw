import { Box, Text } from 'ink'
import { filterTools } from '../input/toolIndex.js'
import type { ToolEntry, ToolKind, ToolState } from '../input/toolIndex.js'
import { clipText } from '../lib/clip-text.js'
import { strWidth } from '../lib/ea-width.js'
import { theme, type Theme } from '../theme.js'

/**
 * Kind/state → palette TOKEN, resolved when the row is drawn.
 *
 * Reading `theme.x` into a module-level table would freeze the colours to the
 * variant that happened to be live at import time — the light palette then drew
 * tool rows in the dark one's greens.
 */
const kindToken: Record<ToolKind, keyof Theme> = { tool: 'tool', mcp: 'accent', skill: 'think' }
const stateToken: Record<ToolState, keyof Theme> = {
  loaded: 'accent',
  idle: 'dim',
  running: 'warn',
  done: 'ok',
  error: 'err',
}
const groupOrder: ToolKind[] = ['mcp', 'tool', 'skill']
const groupLabel: Record<ToolKind, string> = { mcp: 'plugins', tool: 'tools', skill: 'skills' }

/** Marker `● ` — two columns, counted against the row's width. */
const MARKER_COLS = 2
/** Below this a description is a fragment rather than information, so it goes. */
const MIN_DESC_COLS = 8

/** One drawn line: a group heading, or a tool. */
type Line =
  | { kind: 'group'; key: string; label: string; count: number }
  | { kind: 'tool'; key: string; tool: ToolEntry; index: number }

/**
 * One tool row: `● name desc [state]`, fitted to `width`.
 *
 * The desc is CLIPPED, not left to wrap. As three inline `<Text>`s the row asked
 * for more columns than the pane had, and Ink's wrap split the last token down
 * the middle — the pane showed `[loade` / `d]` on consecutive rows, which reads
 * as corruption rather than as truncation. A row that knows its width can end in
 * an honest `…` instead.
 */
function Row({ t, width, selected }: { t: ToolEntry; width?: number; selected: boolean }) {
  const pill = ` [${t.state}]`
  // What is left for the description once the marker, the name and the pill have
  // taken theirs. With no width given (an unfixed pane) the desc is unclipped —
  // the old behaviour, which is correct when nothing is competing for columns.
  const descMax =
    width === undefined ? Infinity : width - MARKER_COLS - strWidth(t.name) - strWidth(pill) - 1
  const desc =
    descMax >= MIN_DESC_COLS ? clipText(t.desc, width === undefined ? Infinity : descMax) : ''
  return (
    <Box>
      <Text color={selected ? theme.accent : theme[kindToken[t.kind]]}>
        {selected ? '› ' : '● '}
      </Text>
      <Text color={selected ? theme.accent : theme.ink} bold>
        {clipText(t.name, width === undefined ? Infinity : width - MARKER_COLS)}
      </Text>
      {desc ? <Text color={theme.dim}> {desc}</Text> : null}
      <Text color={theme[stateToken[t.state]]}>{pill}</Text>
    </Box>
  )
}

/**
 * Start of the visible window that keeps `cursorLine` on screen.
 *
 * A cursor-centred window, not pagination: the arrow keys are the only
 * navigation, so the highlighted row must never be the one scrolled off.
 */
export function toolWindowStart(total: number, cursorLine: number, rows: number): number {
  if (rows <= 0 || total <= rows) return 0
  const centred = cursorLine < 0 ? 0 : cursorLine - Math.floor(rows / 2)
  return Math.max(0, Math.min(centred, total - rows))
}

/**
 * The `/tools` inventory: grouped by kind, each row with a readiness pill.
 *
 * It is both the overlay's whole body and (historically) a docked pane, so the
 * component owns its own fitting: row clipping, and the cursor-following window
 * that keeps a 147-row inventory inside the terminal. `query` / `cursor` come
 * from the reducer (`/tools` is searchable); with no cursor handed in the shelf
 * draws the first window, which is what a docked pane wants.
 */
export function ToolsShelf({
  items,
  query = '',
  width,
  cursor = 0,
  maxRows,
}: {
  items: readonly ToolEntry[]
  query?: string
  width?: number
  cursor?: number
  /** Rows available to the whole shelf (its own header included), when bounded. */
  maxRows?: number
}) {
  const shown = filterTools(items, query)
  // The GROUP order is the drawing order, so the cursor indexes this list — not
  // the feed's original interleaved order.
  const ordered = groupOrder.flatMap((g) => shown.filter((t) => t.kind === g))
  const sel = Math.min(Math.max(cursor, 0), Math.max(ordered.length - 1, 0))

  const lines: Line[] = []
  groupOrder.forEach((g) => {
    const rows = ordered.filter((t) => t.kind === g)
    if (rows.length === 0) return
    lines.push({ kind: 'group', key: g, label: groupLabel[g], count: rows.length })
    for (const t of rows) {
      lines.push({ kind: 'tool', key: t.name, tool: t, index: ordered.indexOf(t) })
    }
  })
  const cursorLine = lines.findIndex((l) => l.kind === 'tool' && l.index === sel)
  const budget = maxRows === undefined ? lines.length + 1 : Math.max(1, maxRows)
  const listRows = Math.max(1, budget - 1) // header line
  const start = toolWindowStart(lines.length, cursorLine, listRows)
  const view = lines.slice(start, start + listRows)
  const end = start + view.length

  const counter = `${ordered.length} of ${items.length}`
  const position = lines.length > listRows ? ` · rows ${start + 1}-${end} of ${lines.length}` : ''
  const header = clipText(
    // The cursor marks the filter field; an empty query shows what it is for
    // instead of leaving a bare `❯ ·` that reads as a broken row.
    `❯ ${query || 'filter'} · ${counter}${position}`,
    width ?? Number.MAX_SAFE_INTEGER,
  )

  return (
    <Box flexDirection="column">
      <Text color={theme.dim} wrap="truncate">
        {header}
      </Text>
      {view.map((line) =>
        line.kind === 'group' ? (
          <Text key={`g:${line.key}`} color={theme.dim} bold>
            {clipText(`${line.label} (${line.count})`, width ?? Number.MAX_SAFE_INTEGER)}
          </Text>
        ) : (
          <Row key={`t:${line.key}`} t={line.tool} width={width} selected={line.index === sel} />
        ),
      )}
      {shown.length === 0 ? <Text color={theme.dim}> (no matches)</Text> : null}
    </Box>
  )
}
