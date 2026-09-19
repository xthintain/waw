import { Box, Text } from 'ink'
import type { AgentState } from '../ui-state/model.js'
import { commands } from '../input/commands.js'

/**
 * Bottom shortcut bar (design board 01). Reflects the real mode: plain input,
 * layout mode, or a floating palette — so it is never stale decoration.
 */
export function StatusBar({
  agentState,
  layoutMode,
  grabbing,
  palette,
}: {
  agentState: AgentState
  layoutMode: boolean
  grabbing: boolean
  palette: string | null
}) {
  let left = null
  let right = null
  if (layoutMode) {
    left = (
      <Text color="#45E0C0">
        layout{grabbing ? ' · dragging' : ''} ←→ move · enter grab · esc exit
      </Text>
    )
    right = (
      <Text>
        <Text color="#45E0C0">esc</Text> exit
      </Text>
    )
  } else if (palette) {
    left = <Text color="#45E0C0">{palette} palette ↑↓ filter · enter pick · esc close</Text>
    right = (
      <Text>
        <Text color="#45E0C0">esc</Text> close
      </Text>
    )
  } else {
    left = (
      <Box gap={2}>
        <Text>
          <Text color="#45E0C0">enter</Text> send
        </Text>
        <Text color="#5B6B80">{commands.map((c) => `/${c.name}`).join(' ')}</Text>
      </Box>
    )
    right = (
      <Box gap={2}>
        <Text color="#5B6B80">{agentState}</Text>
        <Text>
          <Text color="#45E0C0">ctrl+shift+l</Text> layout
        </Text>
      </Box>
    )
  }
  return (
    <Box justifyContent="space-between" paddingX={1}>
      {left}
      {right}
    </Box>
  )
}
