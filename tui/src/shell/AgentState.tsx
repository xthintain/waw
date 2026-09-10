import { Box, Text } from 'ink'
import type { AgentState as A } from '../ui-state/model.js'

const meta: Record<A, { color: string; glyph: string; label: string }> = {
  idle: { color: '#5B6B80', glyph: '○', label: 'idle' },
  run: { color: '#4ADE80', glyph: '▮', label: 'running' },
  done: { color: '#45E0C0', glyph: '✓', label: 'done' },
  err: { color: '#FA6B6B', glyph: '✗', label: 'error' },
}

/** Global agent-state pill — idle / running / done / error. */
export function AgentState({ state }: { state: A }) {
  const m = meta[state]
  const glyph = state === 'run' ? '▮▮▮' : m.glyph
  return (
    <Box borderStyle="round" borderColor={m.color} paddingX={1}>
      <Text color={m.color} bold>
        {glyph} {m.label}
      </Text>
    </Box>
  )
}
