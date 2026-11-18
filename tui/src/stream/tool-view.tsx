import { Box, Text } from 'ink'
import type { ReactNode } from 'react'

import { theme, type Theme } from '../theme.js'

import { toneColor } from './tone.js'

import { toolStyle } from './tool-icon.js'

import { toolCommandSegs, toolDrawLines } from './tool-row.js'

import { fmtMs } from '../lib/format.js'

import type { StreamBlock, ToolStatus } from '../ui-state/model.js'

/**
 * Text width available to one annotated body line (undefined ⇒ unknown).
 *
 * ONE expression for both consumers: the renderer folds/splits against it and
 * the row budget measures against it. Two slightly different widths is exactly
 * how a line under-counts one row and the stream overflows its box. The floor
 * keeps a divider sane on a very narrow terminal; it is part of the shared
 * value, so it cannot shift one side without the other.
 */

/**
 * Status → palette token. Token, not hex: the palette is swapped at runtime, and
 * a table of resolved colours would keep drawing the boot variant's greens.
 */
const toolStatusToken: Record<ToolStatus, keyof Theme> = {
  run: 'warn',
  done: 'ok',
  err: 'err',
}

export function toolColor(status: ToolStatus): string {
  return theme[toolStatusToken[status]]
}

/**
 * The card's rendered rows, unclipped — one entry per terminal row.
 *
 * `rowSample` in Stream.tsx measures this card one entry per row, so the array
 * order IS the budget's order; the clip below slices it by index and the two can
 * never disagree about which row is which.
 *
 * Exported so the stream can tell whether the card has any rows left BEFORE it
 * draws the rail beside it — calling the component as a plain function to find
 * out would break its identity (and any hook it ever gains).
 */
export function toolCardRows(
  b: Extract<StreamBlock, { kind: 'tool' }>,
  /**
   * This card is the one `ctrl+o` acts on (the last tool row the band draws).
   *
   * Only that card may advertise the key. Every truncated card used to print
   * `ctrl+o expand`, and on a page with four of them three were lies: the key
   * always went to the last row in the transcript, not the row under the hint.
   * The others say `click` instead, which is a control that really does reach
   * THEM (see `blockClick`).
   */
  hot = false,
): ReactNode[] {
  const c = toolColor(b.status)
  // Category icon + category colour, mirroring the web app's tool cards. The
  // status still owns the badge, so "what ran" and "how it went" stay separable.
  const style = toolStyle(b.name)
  const out = toolDrawLines(b)
  const rows: ReactNode[] = [
    // One <Text>, nested spans — see the text branch: sibling <Text>s in a
    // <Box> are flex items that shrink and chop when the row runs out of room.
    <Text key="head" wrap="truncate">
      <Text>{style.icon} </Text>
      <Text color={style.color} bold>
        {b.name}
      </Text>
      <Text color={c}> {b.status === 'run' ? '●' : b.status === 'done' ? '✓' : '✗'}</Text>
      <Text color={theme.dim}>
        {' '}
        {b.status === 'run' ? 'running' : b.status}
        {b.durationMs !== undefined ? ` · ${fmtMs(b.durationMs)}` : ''}
      </Text>
    </Text>,
  ]
  // The command that ran: verb, switches, quoted argument.
  if (b.note) {
    rows.push(
      <Text key="note" wrap="truncate">
        <Text color={theme.dim}>{'   '}</Text>
        {toolCommandSegs(b.note).map((s, i) => (
          <Text key={i} color={toneColor(s.tone)} bold={s.tone === 'name'}>
            {s.text}
          </Text>
        ))}
      </Text>,
    )
  }
  // What came back. A failure tones the whole block, so the eye lands on the
  // error rather than reading six lines to find it.
  for (const [i, line] of out.lines.entries()) {
    rows.push(
      <Text key={`out${i}`} wrap="truncate">
        <Text color={theme.dim}>{'   │ '}</Text>
        <Text color={b.status === 'err' ? theme.err : toneColor('out')}>{line}</Text>
      </Text>,
    )
  }
  if (out.hidden > 0) {
    rows.push(
      <Text key="hidden" wrap="truncate">
        <Text color={theme.dim}>{'   │ '}</Text>
        <Text color={theme.dim}>{`⋯ ${out.hidden} ${out.where === 'tail' ? 'earlier' : 'more'} · ${
          hot ? 'ctrl+o expand · or click' : 'click to expand'
        }`}</Text>
      </Text>,
    )
  }
  // Post-tool guards (SyntaxGuard / LineCountGuard). Passing checks would
  // otherwise be invisible: only a failure injects text into the output.
  if (b.hooks?.length) {
    rows.push(
      <Text key="hooks" wrap="truncate">
        <Text color={theme.dim}>{'   │ '}</Text>
        {b.hooks.map((h, i) => (
          <Text
            key={h.pluginId}
            color={h.status === 'fail' ? theme.err : h.status === 'skip' ? theme.dim : theme.ok}
          >
            {i > 0 ? ' · ' : ''}
            {h.name} {h.status}
          </Text>
        ))}
      </Text>,
    )
  }
  if (b.expanded && b.output) {
    rows.push(
      <Text key="collapse" wrap="truncate">
        <Text color={theme.dim}>{'   │ '}</Text>
        <Text color={theme.dim}>{hot ? 'ctrl+o collapse · or click' : 'click to collapse'}</Text>
      </Text>,
    )
  }
  return rows
}

/** The rows of a card that fit the window, after `fitStream`'s cut. */
export function clipCardRows(rows: ReactNode[], clipTop: number, clipBottom: number): ReactNode[] {
  if (clipTop <= 0 && clipBottom <= 0) return rows
  return rows.slice(clipTop, Math.max(clipTop, rows.length - Math.max(0, clipBottom)))
}

/**
 * A tool card. `clipTop`/`clipBottom` are ROW counts from `fitStream`: a card
 * straddling the window's edge used to draw whole regardless, and the body band
 * went over its box (the extra rows printed on the frame's bottom border and the
 * terminal kept whatever had been there).
 */
export function Tool({
  b,
  clipTop = 0,
  clipBottom = 0,
  hot = false,
}: {
  b: Extract<StreamBlock, { kind: 'tool' }>
  clipTop?: number
  clipBottom?: number
  /** `ctrl+o` targets this card (see `toolCardRows`). */
  hot?: boolean
}) {
  const kept = clipCardRows(toolCardRows(b, hot), clipTop, clipBottom)
  if (!kept.length) return null
  return <Box flexDirection="column">{kept}</Box>
}

/** Linear interpolation between two `#rrggbb` colors. */
