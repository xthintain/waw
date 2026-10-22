import { Box, Text } from 'ink'
import { theme } from '../theme.js'
import { buildStamp } from '../lib/build-info.js'
import { resolveShellTarget } from '../agent/shell-target.js'

const commands: [string, string][] = [
  ['/new /resume', 'start or restore a session'],
  ['/clear', 'clear the viewport'],
  ['/tools /plugins', 'tool inventory · plugin registry'],
  ['/quit', 'quit waw-tui · or ctrl+c'],
  ['ctrl+shift+l', 'layout mode'],
]

const changelog: [string, string, string][] = [
  ['v0.1.99', '09-10', 'stream viewport · frame budget · IME'],
  ['v0.1.98', '09-09', 'tools / plugin hub'],
  ['v0.1.97', '09-08', 'standalone CLI'],
]

/**
 * New-conversation template (board T0), designed off the app's token palette:
 * one hero (the `waw-tui` wordmark in the single accent), a plain mission
 * line, a hairline, then two quiet lists — Commands and What's new — in clean
 * aligned columns. Rendered only while the viewport is empty; the moment the
 * first block of a conversation lands it is replaced by the stream.
 *
 * `columns` is the CENTER column's width, handed in rather than read from the
 * terminal. It used to reach for `useTerminalSize()` itself, which is the whole
 * terminal — so with a pane docked the card was sized and centred for a width it
 * did not have, and its own frame was painted across the pane's text.
 */
export function EmptyState({ columns }: { columns?: number }) {
  const cols = columns ?? 80
  // A centered card, not a full-width panel: capped well under the band so it
  // reads as the hero rather than filling the screen edge to edge. The floor
  // yields when the center itself is narrow — a card that insists on 44 columns
  // in a 30-column column is the overflow this prop exists to prevent.
  const width = Math.max(Math.min(44, cols - 4), Math.min(cols - 12, 66))
  return (
    <Box flexDirection="column" paddingY={2}>
      <Box justifyContent="center" width="100%">
        <Box
          borderStyle="round"
          borderColor={theme.line}
          width={width}
          flexDirection="column"
          paddingX={3}
          paddingY={1}
        >
          {/* hero — the one accent */}
          <Box flexDirection="column" paddingTop={1}>
            <Text>
              <Text bold color={theme.accent}>
                waw-tui
              </Text>
              <Text color={theme.dim}> v0.1.99</Text>
              {/* When this build was produced — the running process can outlive
                  the dist it started from, so say it up front. */}
              {buildStamp() ? <Text color={theme.dim}>{` · build ${buildStamp()}`}</Text> : null}
            </Text>
            <Text color={theme.ink}>
              {/* Named from the resolver, not a literal: this line claimed "pwsh" on a
                  Linux session whose tools were `sh`/`bash` all along. */}
              {`a terminal AI agent that plans, runs ${resolveShellTarget().name} tools, and streams.`}
            </Text>
          </Box>
          {/* hairline — spans the content area (`width` includes the 2 border cols) */}
          <Box paddingY={1}>
            <Text color={theme.line}>{'─'.repeat(width - 8)}</Text>
          </Box>
          {/* body */}
          <Box flexDirection="column">
            <Text color={theme.dim}>Commands</Text>
            <Box flexDirection="column" paddingY={1}>
              {commands.map(([k, d]) => (
                <Box key={k}>
                  <Text color={theme.accent}>{k.padEnd(16)}</Text>
                  <Text color={theme.dim}>{d}</Text>
                </Box>
              ))}
            </Box>
            <Text color={theme.dim}>Changelog</Text>
            <Box flexDirection="column" paddingY={1}>
              {changelog.map(([v, date, note]) => (
                <Box key={v}>
                  <Text color={theme.accent}>{v.padEnd(9)}</Text>
                  <Text color={theme.dim}>{date.padEnd(7)}</Text>
                  <Text color={theme.ink}>{note}</Text>
                </Box>
              ))}
            </Box>
          </Box>
        </Box>
      </Box>
    </Box>
  )
}
