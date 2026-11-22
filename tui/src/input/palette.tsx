import { Box, Text } from 'ink'
import type { PaletteKind } from '../ui-state/model.js'
import { filterSlash } from '../slash/index.js'
import type { Command } from '../slash/index.js'
import { filterFiles } from './fileIndex.js'
import type { FileEntry } from './fileIndex.js'
import { clipText } from '../lib/clip-text.js'
import { strWidth } from '../lib/ea-width.js'
import { theme } from '../theme.js'

const MAX_ROWS = 6

/**
 * The dropdown above the input: `/` commands or `@` file index. Purely
 * presentational — the reducer owns selection; this maps the filter + cursor to
 * a compact, height-bounded window (a scroll-around-cursor dropdown) and
 * highlights the focused row with `›`. Filtering rules come from the slash
 * module for `/` (so `/reasoning high` keeps listing `reasoning`).
 */
export function Palette({
  kind,
  input,
  cursor,
  columns,
  maxRows,
}: {
  kind: PaletteKind
  /** The raw input line (the module parses name + argument out of it). */
  input: string
  cursor: number
  /** Terminal width, so a long description cannot wrap into a second row. */
  columns?: number
  /** Rows the App budgeted for this dropdown; short terminals get fewer. */
  maxRows?: number
}) {
  const items: (Command | FileEntry)[] =
    kind === '/' ? filterSlash(input) : filterFiles(input.slice(1))
  const head = kind === '/' ? 'commands' : 'files'
  const sel = Math.min(cursor, Math.max(items.length - 1, 0))
  // Border (2) + header (1); at least one item row.
  const limit = Math.max(1, Math.min(MAX_ROWS, (maxRows ?? MAX_ROWS + 3) - 3))
  const start = Math.max(0, Math.min(sel - Math.floor(limit / 2), items.length - limit))
  const view = items.slice(start, start + limit)
  // outer paddingX 1 · border 2 · inner paddingX 1: what a row may occupy.
  const inner = columns === undefined ? Number.MAX_SAFE_INTEGER : Math.max(1, columns - 6)
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor={theme.line} flexDirection="column" paddingX={1}>
        <Text color={theme.dim} wrap="truncate">
          <Text color={theme.accent}>
            {kind} {head}
          </Text>{' '}
          type to filter · ↑↓ · enter
        </Text>
        {view.length === 0 ? (
          <Text color={theme.dim}> (no matches)</Text>
        ) : (
          view.map((it, i) => {
            const idx = start + i
            const isSel = idx === sel
            const label = kind === '/' ? `/${(it as Command).name}` : (it as FileEntry).path
            const rawDesc = kind === '/' ? (it as Command).desc : (it as FileEntry).desc
            // The keybinding is part of the row: it is the only place a shortcut
            // is advertised next to the command that owns it (`ctrl+n` beside
            // `/new`). It is paid for BEFORE the description, so it is the
            // description that truncates, never the key.
            const kb = kind === '/' ? (it as Command).kb : undefined
            const kbText = kb ? ` · ${kb.toLowerCase()}` : ''
            // Two columns for the marker, one for the space before the description.
            const labelText = clipText(label, inner - 2)
            const descMax = inner - 2 - strWidth(labelText) - 1 - strWidth(kbText)
            const desc = descMax >= 8 ? clipText(rawDesc, descMax) : ''
            return (
              <Box key={label}>
                <Text color={isSel ? theme.accent : theme.dim}>{isSel ? '›' : ' '} </Text>
                <Text color={isSel ? theme.accent : theme.ink} bold={isSel}>
                  {labelText}
                </Text>
                {desc ? <Text color={theme.dim}> {desc}</Text> : null}
                {kbText ? <Text color={theme.dim}>{kbText}</Text> : null}
              </Box>
            )
          })
        )}
      </Box>
    </Box>
  )
}
