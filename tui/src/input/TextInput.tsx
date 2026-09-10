import { Box, Text } from 'ink'

/** Prompt line with a blinking caret. Interactive editing is wired later. */
export function TextInput({ value }: { value: string }) {
  return (
    <Box paddingX={1}>
      <Text color="#45E0C0">❯ </Text>
      <Text>{value}</Text>
      <Text color="#45E0C0">▊</Text>
    </Box>
  )
}
