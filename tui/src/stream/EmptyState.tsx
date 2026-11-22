import { Box, Text } from 'ink'
import { theme } from '../theme.js'
import { buildStamp } from '../lib/build-info.js'
import { resolveShellTarget } from '../agent/shell-target.js'
import { clipText } from '../lib/clip-text.js'

/**
 * The new-conversation card.
 *
 * It is drawn inside the BODY BAND, whose height changes with the terminal and
 * with every open surface (the palette alone takes nine rows). A fixed-height
 * card in a shrinking band does not clip politely: its rows run past the band,
 * into the frame's borders and the stream's rows, and two lines end up printed
 * on top of each other. The card therefore picks a variant that provably fits
 * the rows it is given, and clips every line to the card's inner width.
 *
 * `columns` / `rows` are the CENTER column's width and the body band's height —
 * handed in rather than read from the terminal, so a docked pane or an open
 * palette is accounted for by the caller that knows about it.
 */

const COMMANDS: [string, string][] = [
  ['/new /resume', 'start · restore'],
  ['/clear', 'clear viewport'],
  ['/tools /plugins', 'tools · plugins'],
  ['/quit', 'quit · ctrl+c'],
  ['ctrl+shift+l', 'layout mode'],
]

const CHANGELOG: [string, string, string][] = [
  ['v0.1.99', '09-10', 'stream viewport · IME'],
  ['v0.1.98', '09-09', 'tools · plugin hub'],
  ['v0.1.97', '09-08', 'standalone CLI'],
]

/** Rows each variant occupies, chrome (border + paddingY) included. */
const FULL_ROWS = 22
const MEDIUM_ROWS = 17
const BRIEF_ROWS = 15
const COMPACT_ROWS = 9
/** Commands shown by the compact variant. */
const COMPACT_COMMANDS = 3

type Tier = 'full' | 'medium' | 'brief' | 'compact' | 'micro'

function tierFor(rows: number): Tier {
  if (rows >= FULL_ROWS) return 'full'
  if (rows >= MEDIUM_ROWS) return 'medium'
  if (rows >= BRIEF_ROWS) return 'brief'
  if (rows >= COMPACT_ROWS) return 'compact'
  return 'micro'
}

export function EmptyState({ columns, rows }: { columns?: number; rows?: number }) {
  const cols = columns ?? 80
  const avail = rows ?? 24
  // No band height (a pipe, or a harness that reports no rows) means "no bound":
  // do not turn the unbounded sentinel into a Box height — a height of
  // MAX_SAFE_INTEGER asks Ink's border renderer for a string it cannot allocate.
  const height = rows === undefined ? undefined : Math.max(0, rows)
  // A centered card, not a full-width panel: capped well under the band so it
  // reads as the hero. The floor yields when the center itself is narrow.
  const width = Math.max(8, Math.max(Math.min(44, cols - 4), Math.min(cols - 12, 66)))
  const inner = Math.max(1, width - 8) // border (2) + paddingX (3 each side)
  const tier = tierFor(avail)
  const stamp = buildStamp()

  if (tier === 'micro') {
    return (
      <Box height={height} justifyContent="center" overflow="hidden">
        <Text color={theme.dim}>{clipText(`waw · /help`, Math.max(1, cols - 2))}</Text>
      </Box>
    )
  }

  const wordmark = clipText(`waw v0.1.99${stamp ? ` · build ${stamp}` : ''}`, inner)
  const mission = [
    'a terminal AI agent that plans,',
    `runs ${resolveShellTarget().name} tools, and streams.`,
  ].map((line) => clipText(line, inner))
  const commandRows = tier === 'compact' ? COMMANDS.slice(0, COMPACT_COMMANDS) : COMMANDS

  return (
    <Box
      height={height}
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
      overflow="hidden"
    >
      <Box
        borderStyle="round"
        borderColor={theme.line}
        width={width}
        flexDirection="column"
        paddingX={3}
        paddingY={1}
      >
        <Text>
          <Text bold color={theme.accent}>
            {wordmark.split(' ')[0]}
          </Text>
          <Text color={theme.dim}>{wordmark.slice('waw'.length)}</Text>
        </Text>
        {tier === 'compact' ? null : (
          <Box flexDirection="column">
            {mission.map((line) => (
              <Text key={line} color={theme.ink}>
                {line}
              </Text>
            ))}
          </Box>
        )}
        {tier === 'brief' || tier === 'compact' ? null : (
          <Box paddingY={1}>
            <Text color={theme.line}>{'─'.repeat(inner)}</Text>
          </Box>
        )}
        <Box flexDirection="column">
          <Text color={theme.dim}>Commands</Text>
          <Box flexDirection="column" paddingTop={1}>
            {commandRows.map(([k, d]) => (
              <Text key={k}>
                <Text color={theme.accent}>{k.padEnd(16)}</Text>
                <Text color={theme.dim}>{clipText(d, inner - 16)}</Text>
              </Text>
            ))}
          </Box>
        </Box>
        {tier === 'full' ? (
          <Box flexDirection="column">
            <Text color={theme.dim}>Changelog</Text>
            <Box flexDirection="column" paddingTop={1}>
              {CHANGELOG.map(([v, date, note]) => (
                <Text key={v}>
                  <Text color={theme.accent}>{v.padEnd(9)}</Text>
                  <Text color={theme.dim}>{date.padEnd(7)}</Text>
                  <Text color={theme.ink}>{clipText(note, inner - 16)}</Text>
                </Text>
              ))}
            </Box>
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}
