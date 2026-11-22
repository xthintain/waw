import { Box, Text } from 'ink'
import { strWidth } from '../lib/ea-width.js'
import { theme } from '../theme.js'

/**
 * The `h` view inside `/plugins`: the plugin-authoring contract, reflowed to the
 * terminal and paged.
 *
 * The text used to be drawn one source line per row with Ink's default wrap. On
 * a real terminal that was not a wrap at all: each over-long line folded into
 * extra rows the layout had not reserved, so the pane painted over itself and
 * two contracts ended up interleaved glyph by glyph. The fix is to wrap the text
 * HERE, in display columns, and hand the pager an offset — then every drawn row
 * is one reserved row.
 */

/** Wrap one source line to `width` display columns, breaking between words where it can. */
export function wrapHelpLine(line: string, width: number): string[] {
  if (width <= 0) return line === '' ? [''] : [line]
  if (line === '') return ['']
  if (strWidth(line) <= width) return [line]
  const out: string[] = []
  let cur = ''
  let curW = 0
  const flush = () => {
    if (cur) out.push(cur.replace(/\s+$/, ''))
    cur = ''
    curW = 0
  }
  // Whitespace rides with the preceding word, so breaks land between words and
  // an indented continuation line keeps nothing dangling.
  for (const token of line.split(/(\s+)/)) {
    if (token === '') continue
    const tw = strWidth(token)
    if (curW + tw <= width) {
      cur += token
      curW += tw
      continue
    }
    flush()
    if (tw <= width) {
      cur = token.replace(/^\s+/, '')
      curW = strWidth(cur)
      continue
    }
    // A token wider than the row: CJK prose, a long path, a URL. Split it by
    // display columns — that is what the terminal itself would have done.
    for (const ch of token) {
      const cw = strWidth(ch)
      if (curW + cw > width) flush()
      cur += ch
      curW += cw
    }
  }
  flush()
  return out.length > 0 ? out : ['']
}

/** Every line of `text`, wrapped to `width`. */
export function wrapHelpLines(text: string, width: number): string[] {
  return text.split('\n').flatMap((line) => wrapHelpLine(line, width))
}

/** Largest first-visible-line offset for `total` rows shown `rows` at a time. */
export function helpMaxOffset(total: number, rows: number): number {
  return Math.max(0, total - Math.max(1, rows))
}

export function HelpPane({
  text,
  width,
  rows,
  offset,
}: {
  text: string
  /** Content width in display columns. Undefined ⇒ no wrap (pipe/tests). */
  width?: number
  /** Rows available to the whole pane, its position line included. */
  rows?: number
  offset: number
}) {
  const lines = width === undefined ? text.split('\n') : wrapHelpLines(text, width)
  const budget = rows === undefined ? lines.length : Math.max(1, rows)
  const listRows = lines.length > budget ? Math.max(1, budget - 1) : budget
  const max = helpMaxOffset(lines.length, listRows)
  const start = Math.min(Math.max(offset, 0), max)
  const view = lines.slice(start, start + listRows)
  const paged = lines.length > listRows
  return (
    <Box flexDirection="column">
      {paged ? (
        <Text color={theme.dim} wrap="truncate">
          {`help · lines ${start + 1}-${start + view.length} of ${lines.length}`}
        </Text>
      ) : null}
      {view.map((line, i) => (
        // A blank line is a drawn row (Ink drops an empty Text), and every row
        // here is already wrapped: `truncate` is only a last-resort guard.
        <Text key={i} color={theme.dim} wrap="truncate">
          {line || ' '}
        </Text>
      ))}
    </Box>
  )
}
