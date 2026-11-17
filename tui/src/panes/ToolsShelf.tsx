import { Box, Text } from 'ink'
import { filterTools } from '../input/toolIndex.js'
import type { ToolEntry, ToolKind, ToolState } from '../input/toolIndex.js'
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

/**
 * Clip a string to `max` display columns, CJK-aware, ending in `…`.
 *
 * `String#length` counts code units, and these descriptions are Chinese — a
 * 10-char string is 20 columns wide. Measuring with the wrong one is how the row
 * ended up one column short and Ink wrapped it mid-token.
 */
function clip(s: string, max: number): string {
  if (max <= 0) return ''
  if (strWidth(s) <= max) return s
  if (max === 1) return '…'
  let out = ''
  let w = 0
  for (const ch of s) {
    const cw = strWidth(ch)
    if (w + cw > max - 1) break
    out += ch
    w += cw
  }
  return out + '…'
}

/**
 * One tool row: `● name desc [state]`, fitted to `width`.
 *
 * The desc is CLIPPED, not left to wrap. As three inline `<Text>`s the row asked
 * for more columns than the pane had, and Ink's wrap split the last token down
 * the middle — the pane showed `[loade` / `d]` on consecutive rows, which reads
 * as corruption rather than as truncation. A row that knows its width can end in
 * an honest `…` instead.
 */
function Row({ t, width }: { t: ToolEntry; width?: number }) {
  const pill = ` [${t.state}]`
  // What is left for the description once the marker, the name and the pill have
  // taken theirs. With no width given (an unfixed pane) the desc is unclipped —
  // the old behaviour, which is correct when nothing is competing for columns.
  const descMax =
    width === undefined ? Infinity : width - MARKER_COLS - strWidth(t.name) - strWidth(pill) - 1
  const desc =
    descMax >= MIN_DESC_COLS ? clip(t.desc, width === undefined ? Infinity : descMax) : ''
  return (
    <Box>
      <Text color={theme[kindToken[t.kind]]}>● </Text>
      <Text color={theme.ink} bold>
        {clip(t.name, width === undefined ? Infinity : width - MARKER_COLS)}
      </Text>
      {desc ? <Text color={theme.dim}> {desc}</Text> : null}
      <Text color={theme[stateToken[t.state]]}>{pill}</Text>
    </Box>
  )
}

/**
 * The `/tools` inventory pane body (design board /tools). Groups the built-in
 * tools, the ecosystem's servers and any skills, each with a kind marker and a
 * readiness pill.
 *
 * Purely presentational: the rows are handed in, assembled by the feed from the
 * live registry and hub (`buildToolInventory`). It must not reach for a source
 * of its own — that is how this pane ended up rendering a demo list while
 * `/plugins` rendered the truth.
 *
 * `width` is the pane's content width from `planPanes`: this component is the one
 * place that knows how to fit a tool row into it.
 */
export function ToolsShelf({
  items,
  query = '',
  width,
}: {
  items: readonly ToolEntry[]
  query?: string
  width?: number
}) {
  const shown = filterTools(items, query)
  return (
    <Box flexDirection="column" paddingY={1}>
      <Box>
        <Text color={theme.accent}>❯ </Text>
        <Text color={theme.dim}>{query}</Text>
        <Text color={theme.dim}>
          {' '}
          · {shown.length} of {items.length}
        </Text>
      </Box>
      {groupOrder.map((g) => {
        const rows = shown.filter((t) => t.kind === g)
        if (rows.length === 0) return null
        return (
          <Box key={g} flexDirection="column" paddingY={1}>
            <Text color={theme.dim} bold>
              {groupLabel[g]} ({rows.length})
            </Text>
            {rows.map((t) => (
              <Row key={t.name} t={t} width={width} />
            ))}
          </Box>
        )
      })}
      {shown.length === 0 ? <Text color={theme.dim}> (no matches)</Text> : null}
    </Box>
  )
}
