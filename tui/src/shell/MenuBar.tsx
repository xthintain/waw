import { Box, Text } from 'ink'

const items = ['File', 'Session', 'Tools', 'Agent', 'Help']

/** Slim top menu strip; the active menu is accented. */
export function MenuBar() {
  return (
    <Box paddingX={1}>
      {items.map((it, i) => (
        <Text key={it} color={i === 1 ? '#45E0C0' : '#5B6B80'} bold={i === 1}>
          {' '}
          {it}
        </Text>
      ))}
    </Box>
  )
}
