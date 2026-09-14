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

/** Drop the first `top` and last `bottom` lines of a multi-line block's text. */
function clipText(s: string, top: number, bottom: number): string {
  const lines = s.split('\n')
  const start = Math.min(top, lines.length)
  const end = Math.max(start, Math.min(lines.length, lines.length - bottom))
  return lines.slice(start, end).join('\n')
}

function Line({
  b,
  clipTop = 0,
  clipBottom = 0,
}: {
  b: StreamBlock
  clipTop?: number
  clipBottom?: number
}) {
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
      return <Text color="#9D8CFF">✻ {clipText(b.text, clipTop, clipBottom)}</Text>
    case 'text':
      return <Text color="#D8E0EE">{clipText(b.text, clipTop, clipBottom)}</Text>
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

/** The living stream — one rendered line per block, bounded to the viewport. */
export function Stream({
  blocks,
  clipTop = 0,
  clipBottom = 0,
}: {
  blocks: StreamBlock[]
  clipTop?: number
  clipBottom?: number
}) {
  return (
    <Box flexDirection="column">
      {blocks.map((b, i) => (
        <Box key={i} paddingX={1}>
          <Line
            b={b}
            clipTop={i === 0 ? clipTop : 0}
            clipBottom={i === blocks.length - 1 ? clipBottom : 0}
          />
        </Box>
      ))}
    </Box>
  )
}

/** Number of terminal rows a block occupies (text may contain `\n`s). */
export function blockLines(b: StreamBlock): number {
  switch (b.kind) {
    case 'thinking':
    case 'text':
      return b.text ? b.text.split('\n').length : 0
    default:
      return 1
  }
}

export interface FitResult {
  blocks: StreamBlock[]
  clipTop: number
  clipBottom: number
}

/**
 * Select the suffix of blocks that fits `budget` rows again, anchoring the
 * newest content at the bottom. `scroll` browses upward (a line offset from the
 * bottom). When a single block is taller than the window its top lines are
 * dropped (clipTop) and, when scrolled, its tail lines too (clipBottom), so the
 * stream never overflows the pinned footer.
 */
export function fitStream(blocks: StreamBlock[], budget: number, scroll = 0): FitResult {
  const n = blocks.length
  if (n === 0 || budget <= 0) return { blocks: [], clipTop: 0, clipBottom: 0 }
  const heights = blocks.map(blockLines)
  const total = heights.reduce((a, b) => a + b, 0)
  const maxScroll = Math.max(0, total - budget)
  const s = Math.min(Math.max(0, scroll), maxScroll)
  const bottom = total - s
  const top = Math.max(0, bottom - budget)

  let acc = 0
  let start = 0
  let clipTop = 0
  for (let i = 0; i < n; i++) {
    const h = heights[i]!
    if (acc + h > top) {
      start = i
      clipTop = Math.max(0, top - acc)
      break
    }
    acc += h
  }

  acc = 0
  let end = n - 1
  let clipBottom = 0
  for (let i = start; i < n; i++) {
    const h = heights[i]!
    acc += h
    if (acc >= bottom) {
      end = i
      clipBottom = Math.max(0, acc - bottom)
      break
    }
  }

  return { blocks: blocks.slice(start, end + 1), clipTop, clipBottom }
}
