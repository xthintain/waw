import { Box, Text } from 'ink'
import type { HitlData } from '../ui-state/model.js'

export function HitlPrompt({ hitl }: { hitl: HitlData }) {
  return (
    <Box paddingX={1}>
      <Text color="#45E0C0">▌</Text>
      <Text color="#D8E0EE"> {hitl.prompt}</Text>
      {hitl.suggest ? <Text color="#5B6B80"> · 例如 {hitl.suggest}</Text> : null}
    </Box>
  )
}
