import { Text } from 'ink'
import type { AgentState as A } from '../ui-state/model.js'

const meta: Record<A, { color: string; glyph: string; label: string }> = {
  idle: { color: '#5B6B80', glyph: '○', label: 'idle' },
  run: { color: '#4ADE80', glyph: '▮▮▮', label: 'running' },
  done: { color: '#45E0C0', glyph: '✓', label: 'done' },
  err: { color: '#FA6B6B', glyph: '✗', label: 'error' },
}

/**
 * Global agent-state chip — idle / running / done / error. Rendered as a
 * single line (no border) so it never inflates the two-line header.
 */
export function AgentState({ state }: { state: A }) {
  const m = meta[state]
  return (
    <Text color={m.color} bold>
      {m.glyph} {m.label}
    </Text>
  )
}
