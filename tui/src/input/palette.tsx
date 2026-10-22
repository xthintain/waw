import { Box, Text } from 'ink'
import type { PaletteKind } from '../ui-state/model.js'
import { filterSlash } from '../slash/index.js'
import type { Command } from '../slash/index.js'
import { filterFiles } from './fileIndex.js'
import type { FileEntry } from './fileIndex.js'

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
}: {
  kind: PaletteKind
  /** The raw input line (the module parses name + argument out of it). */
  input: string
  cursor: number
}) {
  const items: (Command | FileEntry)[] =
    kind === '/' ? filterSlash(input) : filterFiles(input.slice(1))
  const head = kind === '/' ? 'commands' : 'files'
  const sel = Math.min(cursor, Math.max(items.length - 1, 0))
  const start = Math.max(0, Math.min(sel - Math.floor(MAX_ROWS / 2), items.length - MAX_ROWS))
  const view = items.slice(start, start + MAX_ROWS)
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="#1B2536" flexDirection="column" paddingX={1}>
        <Text>
          <Text color="#45E0C0">
            {kind} {head}
          </Text>
          <Text color="#5B6B80"> type to filter · ↑↓ · enter</Text>
        </Text>
        {view.length === 0 ? (
          <Text color="#5B6B80"> (no matches)</Text>
        ) : (
          view.map((it, i) => {
            const idx = start + i
            const isSel = idx === sel
            const label = kind === '/' ? `/${(it as Command).name}` : (it as FileEntry).path
            const desc = kind === '/' ? (it as Command).desc : (it as FileEntry).desc
            return (
              <Box key={label}>
                <Text color={isSel ? '#45E0C0' : '#5B6B80'}>{isSel ? '›' : ' '} </Text>
                <Text color={isSel ? '#45E0C0' : '#D8E0EE'} bold={isSel}>
                  {label}
                </Text>
                <Text color="#5B6B80"> {desc}</Text>
              </Box>
            )
          })
        )}
      </Box>
    </Box>
  )
}
