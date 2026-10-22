import { Box, Text } from 'ink'
import { filterTools } from '../input/toolIndex.js'
import type { ToolEntry, ToolKind, ToolState } from '../input/toolIndex.js'
import { strWidth } from '../lib/ea-width.js'

const kindColor: Record<ToolKind, string> = { tool: '#7FA9F0', mcp: '#45E0C0', skill: '#9D8CFF' }
const stateColor: Record<ToolState, string> = {
  loaded: '#45E0C0',
  idle: '#5B6B80',
  running: '#F5B942',
  done: '#4ADE80',
  error: '#FA6B6B',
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
      <Text color={kindColor[t.kind]}>● </Text>
      <Text color="#D8E0EE" bold>
        {clip(t.name, width === undefined ? Infinity : width - MARKER_COLS)}
      </Text>
      {desc ? <Text color="#5B6B80"> {desc}</Text> : null}
      <Text color={stateColor[t.state]}>{pill}</Text>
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
        <Text color="#45E0C0">❯ </Text>
        <Text color="#5B6B80">{query}</Text>
        <Text color="#5B6B80">
          {' '}
          · {shown.length} of {items.length}
        </Text>
      </Box>
      {groupOrder.map((g) => {
        const rows = shown.filter((t) => t.kind === g)
        if (rows.length === 0) return null
        return (
          <Box key={g} flexDirection="column" paddingY={1}>
            <Text color="#5B6B80" bold>
              {groupLabel[g]} ({rows.length})
            </Text>
            {rows.map((t) => (
              <Row key={t.name} t={t} width={width} />
            ))}
          </Box>
        )
      })}
      {shown.length === 0 ? <Text color="#5B6B80"> (no matches)</Text> : null}
    </Box>
  )
}
