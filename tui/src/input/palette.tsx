import { Box, Text } from 'ink'
import type { PaletteKind } from '../ui-state/model.js'
import { filterCommands } from './commands.js'
import type { Command } from './commands.js'
import { filterFiles } from './fileIndex.js'
import type { FileEntry } from './fileIndex.js'

/**
 * The floating palette above the input: `/` commands or `@` file index. Purely
 * presentational — the reducer owns selection; this maps the filter + cursor to
 * the visible list and highlights the focused row with `›`.
 */
export function Palette({
  kind,
  query,
  cursor,
}: {
  kind: PaletteKind
  query: string
  cursor: number
}) {
  const items: (Command | FileEntry)[] = kind === '/' ? filterCommands(query) : filterFiles(query)
  const head = kind === '/' ? 'commands' : 'files'
  const sel = Math.min(cursor, Math.max(items.length - 1, 0))
  return (
    <Box flexDirection="column" paddingX={1} paddingY={0}>
      <Box>
        <Text color="#45E0C0">
          {kind} {head}
        </Text>
        <Text color="#5B6B80"> type to filter · ↑↓ · enter</Text>
      </Box>
      {items.length === 0 ? (
        <Text color="#5B6B80"> (no matches)</Text>
      ) : (
        items.map((it, i) => {
          const isSel = i === sel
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
  )
}
