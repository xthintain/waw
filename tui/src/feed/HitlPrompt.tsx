import { Box, Text } from 'ink'
import type { HitlData } from '../ui-state/model.js'
import { theme } from '../theme.js'

/**
 * The approval gate — the one prompt that stops a destructive command.
 *
 * It names its keys because the reader is being asked to make a careful
 * decision, and `parseHtlAnswer` accepts only `y`/`yes`/`approve`: showing the
 * question without the keys leaves the user guessing exactly where guessing is
 * most expensive. Interface copy is English, like the rest of the chrome.
 */
export function HitlPrompt({ hitl }: { hitl: HitlData }) {
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text wrap="truncate">
        <Text color={theme.accent}>▌ </Text>
        <Text color={theme.ink}>{hitl.prompt}</Text>
      </Text>
      <Text wrap="truncate">
        <Text color={theme.dim}>{'  '}</Text>
        <Text color={theme.ok}>y</Text>
        <Text color={theme.dim}> approve · </Text>
        <Text color={theme.err}>n</Text>
        <Text color={theme.dim}> deny · enter to send</Text>
        {hitl.suggest ? <Text color={theme.dim}>{` · e.g. ${hitl.suggest}`}</Text> : null}
      </Text>
    </Box>
  )
}
