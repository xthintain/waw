import { Box, Text } from 'ink'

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
 * New-conversation template (board T0): program info · keybindings · changelog.
 * A fresh session (first run, /new, /clear) opens with this context instead of
 * a bare cursor. No demo starters — just the facts about the running program.
 */
export function EmptyState() {
  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      <Box>
        <Text color="#45E0C0" bold>
          waw-tui
        </Text>
        <Text color="#5B6B80">
          {' '}
          v0.1.99 — a terminal AI agent: plan, run pwsh tools, stream the answer.
        </Text>
      </Box>
      <Box flexDirection="column" paddingY={1}>
        {keys.map(([k, d]) => (
          <Box key={k}>
            <Text color="#45E0C0">{k}</Text>
            <Text color="#5B6B80"> {d}</Text>
          </Box>
        ))}
      </Box>
      <Box flexDirection="column">
        <Text color="#5B6B80" bold>
          CHANGELOG
        </Text>
        {changelog.map(([v, date, t]) => (
          <Box key={v}>
            <Text color="#45E0C0">{v}</Text>
            <Text color="#5B6B80"> {date} </Text>
            <Text color="#D8E0EE">{t}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  )
}
