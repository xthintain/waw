import { Box, Text } from 'ink'
import type { StreamBlock, ToolStatus } from '../ui-state/model.js'

const toolColor: Record<ToolStatus, string> = {
  run: '#F5B942',
  done: '#4ADE80',
  err: '#FA6B6B',
}

const toolGlyph: Record<ToolStatus, string> = {
  run: '● ◐',
  done: '●',
  err: '●',
}

function Tool({ b }: { b: Extract<StreamBlock, { kind: 'tool' }> }) {
  const c = toolColor[b.status]
  return (
    <Box>
      <Text color={c}>{toolGlyph[b.status]} </Text>
      <Text color="#7FA9F0" bold>
        {b.name}
      </Text>
      <Text color="#5B6B80">
        {' '}
        {b.status === 'run' ? `running · ${b.duration ?? ''}` : `${b.status} · ${b.duration ?? ''}`}
      </Text>
    </Box>
  )
}

function Line({ b }: { b: StreamBlock }) {
  switch (b.kind) {
    case 'user':
      return (
        <Box>
          <Text color="#45E0C0">❯ </Text>
          <Text color="#D8E0EE" bold backgroundColor="#123028">
            {b.text}
          </Text>
        </Box>
      )
    case 'open':
      return (
        <Text color="#45E0C0">
          ╭─◈─ {b.label} <Text color="#1B2536">────────────</Text>
        </Text>
      )
    case 'thinking':
      return <Text color="#9D8CFF">✻ {b.text}</Text>
    case 'text':
      return <Text color="#D8E0EE">{b.text}</Text>
    case 'tool':
      return <Tool b={b} />
    case 'close':
      return (
        <Text color="#5B6B80">
          <Text color="#1B2536">────────────</Text> ──◈─╮
        </Text>
      )
    case 'meta':
      return <Text color="#5B6B80">{b.text}</Text>
  }
}

/** The living stream — one rendered line per block, offset by scroll. */
export function Stream({ blocks, scroll }: { blocks: StreamBlock[]; scroll?: number }) {
  const visible = scroll ? blocks.slice(scroll) : blocks
  return (
    <Box flexDirection="column">
      {visible.map((b, i) => (
        <Box key={i} paddingX={1}>
          <Line b={b} />
        </Box>
      ))}
    </Box>
  )
}
