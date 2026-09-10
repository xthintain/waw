import { Box, Text } from 'ink'

/** Bottom shortcut-hint bar (design board 01). */
export function StatusBar() {
  return (
    <Box justifyContent="space-between" paddingX={1}>
      <Box gap={2}>
        <Text>
          <Text color="#45E0C0">enter</Text> send
        </Text>
        <Text color="#5B6B80">/new /resume /clear /help /tools</Text>
      </Box>
      <Box gap={2}>
        <Text>
          <Text color="#45E0C0">ctrl+e</Text> expand
        </Text>
        <Text>
          <Text color="#45E0C0">y/n/e</Text> approve
        </Text>
      </Box>
    </Box>
  )
}
