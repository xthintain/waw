import { useState, useEffect } from 'react'
import { Box, Text } from 'ink'
import { strWidth } from '../lib/ea-width.js'
import { theme } from '../theme.js'

/** A blinking caret. Timers only run in a real TTY; tests see a steady caret. */
function useBlink(): boolean {
  const [on, setOn] = useState(true)
  useEffect(() => {
    const t = setInterval(() => setOn((v) => !v), 530)
    return () => clearInterval(t)
  }, [])
  return on
}

/** The last characters of `text` that fit in `width` display columns. */
function tail(text: string, width: number): string {
  if (width <= 0) return ''
  let out = ''
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i]!
    const next = ch + out
    if (strWidth(next) > width) break
    out = next
  }
  return out
}

/** The first characters of `text` that fit in `width` display columns. */
function head(text: string, width: number): string {
  if (width <= 0) return ''
  let out = ''
  for (const ch of text) {
    if (strWidth(out + ch) > width) break
    out += ch
  }
  return out
}

/**
 * The prompt line. Purely presentational — the App owns the reducer and the
 * keyboard routing; this renders the editable buffer with the caret at `cursor`
 * and (when a palette is open) a small `…` gutter hint.
 *
 * Only one row tall at ANY width: `❯`, the caret and the palette hint are
 * fixed-width, and a buffer longer than the row is windowed around the caret
 * (tail of what is behind it, head of what is ahead of it) instead of letting
 * Yoga fold the prompt into several rows and push the caret off screen.
 */
export function TextInput({
  value,
  cursor,
  palette,
  columns,
}: {
  value: string
  cursor: number
  palette: string | null
  /** Terminal width. Undefined (pipe / harness) ⇒ render the whole buffer. */
  columns?: number
}) {
  const blink = useBlink()
  const before = value.slice(0, cursor)
  const after = value.slice(cursor)
  const hint = palette ? ` ┃ ${palette}` : ''
  // paddingX(1) + `❯ ` + caret + the palette hint.
  const avail =
    columns === undefined
      ? Number.MAX_SAFE_INTEGER
      : Math.max(1, columns - 2 - 2 - 1 - strWidth(hint))

  // The caret must stay visible, so what follows it only ever takes the right
  // half of the room; the rest shows the TAIL of what was typed (the typing
  // edge is the interesting part of a long buffer).
  //
  // A clipped side says so with a `…`: a long buffer that shows only its last
  // characters is indistinguishable from one that starts there, so the line
  // reads as having LOST the beginning. The marker costs one column and is
  // taken from the text it marks, so the row still measures exactly `avail`.
  const half = Math.floor(avail / 2)
  let shownAfter = columns === undefined ? after : head(after, half)
  // The marker is only worth drawing when a character still fits beside it;
  // at two columns there is no room to say both "more" and "what".
  const tailMark = columns !== undefined && after !== '' && shownAfter !== after && half >= 2
  if (tailMark) shownAfter = head(after, half - 1)
  const afterWidth = strWidth(shownAfter) + (tailMark ? 1 : 0)
  const beforeBudget = avail - afterWidth
  let shownBefore = columns === undefined ? before : tail(before, beforeBudget)
  const headMark =
    columns !== undefined && before !== '' && shownBefore !== before && beforeBudget >= 2
  if (headMark) shownBefore = tail(before, beforeBudget - 1)

  return (
    <Box paddingX={1}>
      <Box flexShrink={0}>
        <Text color={theme.accent}>❯ </Text>
      </Box>
      <Text wrap="truncate">
        {headMark ? '…' : ''}
        {shownBefore}
      </Text>
      <Box flexShrink={0}>
        <Text color={theme.accent}>{blink ? '▊' : ' '}</Text>
      </Box>
      <Text wrap="truncate">
        {shownAfter}
        {tailMark ? '…' : ''}
      </Text>
      {palette ? (
        <Box flexShrink={0}>
          <Text color={theme.dim}>{hint}</Text>
        </Box>
      ) : null}
    </Box>
  )
}
