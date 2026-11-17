import { Box, Text } from 'ink'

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

export function Tool({ b }: { b: Extract<StreamBlock, { kind: 'tool' }> }) {
  const c = toolColor(b.status)
  // Category icon + category colour, mirroring the web app's tool cards. The
  // status still owns the badge, so "what ran" and "how it went" stay separable.
  const style = toolStyle(b.name)
  const out = toolDrawLines(b)
  return (
    <Box flexDirection="column">
      {/* One <Text>, nested spans — see the text branch: sibling <Text>s in a
          <Box> are flex items that shrink and chop when the row runs out of room. */}
      <Text wrap="truncate">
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
      </Text>
      {/* The command that ran: verb, switches, quoted argument. */}
      {b.note ? (
        <Text wrap="truncate">
          <Text color={theme.dim}>{'   '}</Text>
          {toolCommandSegs(b.note).map((s, i) => (
            <Text key={i} color={toneColor(s.tone)} bold={s.tone === 'name'}>
              {s.text}
            </Text>
          ))}
        </Text>
      ) : null}
      {/* What came back. A failure tones the whole block, so the eye lands on
          the error rather than reading six lines to find it. */}
      {out.lines.map((line, i) => (
        <Text key={i} wrap="truncate">
          <Text color={theme.dim}>{'   │ '}</Text>
          <Text color={b.status === 'err' ? theme.err : toneColor('out')}>{line}</Text>
        </Text>
      ))}
      {out.hidden > 0 ? (
        <Text wrap="truncate">
          <Text color={theme.dim}>{'   │ '}</Text>
          <Text
            color={theme.dim}
          >{`⋯ ${out.hidden} ${out.where === 'tail' ? 'earlier' : 'more'} · ctrl+o expand`}</Text>
        </Text>
      ) : null}
      {/* Post-tool guards (SyntaxGuard / LineCountGuard). Passing checks would
          otherwise be invisible: only a failure injects text into the output. */}
      {b.hooks?.length ? (
        <Text wrap="truncate">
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
        </Text>
      ) : null}
      {b.expanded && b.output ? (
        <Text wrap="truncate">
          <Text color={theme.dim}>{'   │ '}</Text>
          <Text color={theme.dim}>{'ctrl+o collapse'}</Text>
        </Text>
      ) : null}
    </Box>
  )
}

/** Linear interpolation between two `#rrggbb` colors. */
