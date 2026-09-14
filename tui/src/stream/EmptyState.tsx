import { Box, Text } from 'ink'
import { theme } from '../theme.js'

const changelog: [string, string, string][] = [
  ['v0.1.99', '09-10', 'stream viewport · frame budget · scroll · IME'],
  ['v0.1.98', '09-09', 'tools / plugin hub'],
  ['v0.1.97', '09-08', 'standalone CLI'],
]

const keys: [string, string][] = [
  ['/new · /resume', 'start or restore a session'],
  ['/clear', 'clear the viewport'],
  ['/tools · /plugins', 'tool inventory · plugin registry'],
  ['ctrl+shift+l', 'layout mode'],
]

/**
 * New-conversation template (board T0) — program info, keybindings, changelog,
 * presented inside a large rounded panel so a fresh session opens with context
 * instead of a bare cursor. Rendered only while the viewport is empty; the
 * moment the first block of a conversation lands, this is replaced by the
 * stream and disappears. No demo starters or product branding.
 */
export function EmptyState() {
  const cols =
    typeof process.stdout.columns === 'number' && process.stdout.columns > 0
      ? process.stdout.columns
      : 80
  const panelWidth = Math.max(44, Math.min(cols - 4, 84))
  return (
    <Box flexDirection="column" paddingY={2}>
      <Box justifyContent="center">
        <Box
          borderStyle="round"
          borderColor={theme.dim}
          width={panelWidth}
          flexDirection="column"
          paddingX={3}
          paddingY={1}
        >
          <Box>
            <Text color={theme.accent} bold>
              waw-tui
            </Text>
            <Text color={theme.ink}> v0.1.99</Text>
          </Box>
          <Text color={theme.dim}>
            a terminal AI agent — plan, run pwsh tools, stream the answer.
          </Text>
          <Box flexDirection="column" paddingY={1}>
            {keys.map(([k, d]) => (
              <Box key={k}>
                <Text color={theme.accent}>{k}</Text>
                <Text color={theme.dim}> {d}</Text>
              </Box>
            ))}
          </Box>
          <Box flexDirection="column">
            <Text color={theme.dim} bold>
              CHANGELOG
            </Text>
            {changelog.map(([v, date, t]) => (
              <Box key={v}>
                <Text color={theme.accent}>{v}</Text>
                <Text color={theme.dim}> {date} </Text>
                <Text color={theme.ink}>{t}</Text>
              </Box>
            ))}
          </Box>
        </Box>
      </Box>
    </Box>
  )
}
