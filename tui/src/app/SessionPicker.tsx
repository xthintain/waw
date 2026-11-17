/**
 * The `/resume` picker's drawing half.
 *
 * A fullscreen list rather than a line in the transcript: the transcript copy
 * could be read but never operated, and a session row needs more than an id to
 * be choosable — a title, when it was last touched, and (when it is not the
 * current directory) where it lives.
 *
 * The window is computed around the cursor rather than paginated: the key that
 * moves the cursor is the only navigation, so the highlighted row must never be
 * the one scrolled off. The visible list comes from the SAME helper the reducer
 * uses (`visibleSessions`), which is what keeps Enter and the highlight aligned.
 */
import { Box, Text } from 'ink'
import type { SessionPickerState, SessionRow } from '../ui-state/model.js'
import { SESSION_GROUP_LABEL, groupBreak, visibleSessions } from '../ui-state/session-picker.js'
import { strWidth } from '../lib/ea-width.js'
import { glyph, theme } from '../theme.js'

/** Truncate to `max` columns, measuring CJK double-width characters properly. */
function clip(text: string, max: number): string {
  if (max <= 1) return ''
  if (strWidth(text) <= max) return text
  let out = ''
  for (const ch of text) {
    if (strWidth(out + ch) > max - 1) break
    out += ch
  }
  return `${out}…`
}

/** `3m`, `5h`, `12d` — enough to tell two same-titled sessions apart. */
function age(updatedAt: number, now: number): string {
  const ms = Math.max(0, now - updatedAt)
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

/** The last path segment, so an `other` row says which project it belongs to. */
function dirName(root: string): string {
  const seg = root
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop()
  return seg || root
}

const ID_COLS = 8
const AGE_COLS = 4

function Row({
  row,
  selected,
  width,
  now,
}: {
  row: SessionRow
  selected: boolean
  width: number
  now: number
}) {
  const tail = row.scope === 'other' && row.workspaceRoot ? `  ${dirName(row.workspaceRoot)}` : ''
  const prefix = `${selected ? glyph.caret : ' '} ${row.id.slice(0, ID_COLS)}  `
  const fixed = strWidth(prefix) + AGE_COLS + strWidth(tail) + 1
  const title = clip(row.title || '(untitled)', Math.max(8, width - fixed))
  return (
    <Text color={selected ? theme.accent : theme.ink} bold={selected}>
      {prefix}
      {title}
      <Text color={theme.dim}>
        {'  '}
        {age(row.updatedAt, now).padStart(AGE_COLS)}
        {tail}
      </Text>
    </Text>
  )
}

export function SessionPicker({
  picker,
  width,
  maxRows,
}: {
  picker: SessionPickerState | null
  /** Terminal columns; the overlay's inner width when known. */
  width?: number
  /** Rows the overlay body can paint. */
  maxRows: number
}) {
  if (!picker) return null
  const now = Date.now()
  const w = Math.max(20, (width ?? 80) - 2)

  if (picker.loading) {
    return <Text color={theme.dim}>reading sessions…</Text>
  }

  const visible = visibleSessions(picker)
  if (visible.length === 0) {
    return (
      <Text color={theme.dim}>
        {picker.rows.length > 0
          ? 'no sessions in this directory — press a for all directories'
          : 'no saved sessions'}
      </Text>
    )
  }

  const limit = Math.max(3, maxRows)
  const cursor = Math.min(picker.cursor, visible.length - 1)
  const start = Math.max(0, Math.min(cursor - Math.floor(limit / 2), visible.length - limit))
  const windowRows = visible.slice(start, start + limit)

  return (
    <Box flexDirection="column">
      {windowRows.map((row, i) => {
        const index = start + i
        const head = groupBreak(visible, index)
        return (
          <Box key={row.id} flexDirection="column">
            {head ? (
              // Every group is labelled, including the first: "this directory"
              // is the answer to "why am I not seeing everything?", and a list
              // that silently omits rows reads as an empty list.
              <Text color={theme.dim}>{SESSION_GROUP_LABEL[head]}</Text>
            ) : null}
            <Row row={row} selected={index === cursor} width={w} now={now} />
          </Box>
        )
      })}
      {visible.length > limit ? (
        <Text color={theme.dim}>
          {` ${start + 1}–${Math.min(start + limit, visible.length)} of ${visible.length}`}
        </Text>
      ) : null}
    </Box>
  )
}
