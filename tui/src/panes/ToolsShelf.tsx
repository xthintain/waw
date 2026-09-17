import { Box, Text } from 'ink'
import { filterTools } from '../input/toolIndex.js'
import type { ToolEntry, ToolKind, ToolState } from '../input/toolIndex.js'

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

function Row({ t }: { t: ToolEntry }) {
  return (
    <Box>
      <Text color={kindColor[t.kind]}>● </Text>
      <Text color="#D8E0EE" bold>
        {t.name}
      </Text>
      <Text color="#5B6B80"> {t.desc}</Text>
      <Text color={stateColor[t.state]}> [{t.state}]</Text>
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
 */
export function ToolsShelf({ items, query = '' }: { items: readonly ToolEntry[]; query?: string }) {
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
              <Row key={t.name} t={t} />
            ))}
          </Box>
        )
      })}
      {shown.length === 0 ? <Text color="#5B6B80"> (no matches)</Text> : null}
    </Box>
  )
}
