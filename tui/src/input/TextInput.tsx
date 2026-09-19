import { useState, useEffect } from 'react'
import { Box, Text } from 'ink'

/** A blinking caret. Timers only run in a real TTY; tests see a steady caret. */
function useBlink(): boolean {
  const [on, setOn] = useState(true)
  useEffect(() => {
    const t = setInterval(() => setOn((v) => !v), 530)
    return () => clearInterval(t)
  }, [])
  return on
}

/**
 * The prompt line. Purely presentational — the App owns the reducer and the
 * keyboard routing; this renders the editable buffer with the caret at `cursor`
 * and (when a palette is open) a small `…` gutter hint.
 */
export function TextInput({
  value,
  cursor,
  palette,
}: {
  value: string
  cursor: number
  palette: string | null
}) {
  const blink = useBlink()
  const before = value.slice(0, cursor)
  const after = value.slice(cursor)
  return (
    <Box paddingX={1}>
      <Text color="#45E0C0">❯ </Text>
      <Text>{before}</Text>
      <Text color="#45E0C0">{blink ? '▊' : ' '}</Text>
      <Text>{after}</Text>
      {palette ? <Text color="#5B6B80"> ┃ {palette}</Text> : null}
    </Box>
  )
}
