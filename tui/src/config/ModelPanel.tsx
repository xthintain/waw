import { Box, Text } from 'ink'
import { COLS, at, modelRow } from './panel-columns.js'
import { modelRows } from './model-panel.js'
import type { ModelPanelState } from './model-panel.js'
import { windowRowRange } from '../lib/window-rows.js'
import { theme } from '../theme.js'

/**
 * The `/model` panel — which model of the provider in force.
 *
 * The same shape as `/config`, on purpose: a list under one cursor, a filter line, a
 * footer that names its own keys. The two commands are a bundle ("which provider" /
 * "which model of it"), so someone who has used one should not have to learn the other.
 *
 * Rows are ONE string each and the columns come from `panel-columns` — Ink trims the
 * whitespace between nested `<Text>` nodes, so padding assembled from parts is silently
 * eaten (measured; see the note in ProviderPicker).
 */
export function ModelPanel({
  state,
  maxRows,
}: {
  state: ModelPanelState
  /** Rows the overlay can give the panel, header/filter/notice included. */
  maxRows?: number
}) {
  const shown = modelRows(state)
  // header (2 with its margin) + filter row + the empty/notice rows.
  const reserved = 3 + (shown.length === 0 ? 1 : 0) + (state.notice ? 2 : 0)
  const budget = maxRows === undefined ? Number.MAX_SAFE_INTEGER : Math.max(1, maxRows - reserved)
  const sel = Math.min(Math.max(state.cursor, 0), Math.max(shown.length - 1, 0))
  const range =
    maxRows === undefined
      ? { start: 0, end: shown.length }
      : windowRowRange(
          shown.map(() => 1),
          sel,
          budget,
        )
  const view = shown.slice(range.start, range.end)
  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Text color={theme.think}>{'◇ '}</Text>
        <Text bold color={theme.ink}>
          {'model'}
        </Text>
        {/* Which provider these models belong to: a model is only meaningful inside one,
            and the header is where that is said once instead of on every row. */}
        <Text color={theme.dim}>{'   ' + state.provider.label + '  '}</Text>
        <Text color={theme.dim}>{state.provider.id}</Text>
        {state.loading ? <Text color={theme.dim}>{'   asking the endpoint…'}</Text> : null}
      </Box>

      <Text wrap="truncate">
        <Text color={theme.dim}>
          {' '.repeat(COLS.label) + at(COLS.value, 'filter', COLS.label)}
        </Text>
        <Text color={theme.accent}>{'› '}</Text>
        <Text color={theme.ink}>{state.query}</Text>
        <Text color={theme.accent}>▊</Text>
      </Text>

      {shown.length === 0 ? (
        <Text color={theme.dim}>
          {' '.repeat(COLS.label) +
            (state.query
              ? '(no model matches — backspace to widen)'
              : '(this provider reported no models)')}
        </Text>
      ) : (
        view.map((m, i) => {
          const index = range.start + i
          return (
            // One string per row, built by `modelRow` so the id and its source label
            // can never fuse — the columns are walked there, not offset by
            // arithmetic here. The `●` marks the model in force: the row you are
            // USING is worth telling apart from the row you are looking at.
            <Text
              key={m.id}
              wrap="truncate"
              color={m.id === state.current ? theme.ok : theme.dim}
              bold={index === state.cursor}
            >
              {modelRow({
                mark: index === state.cursor ? '›' : m.id === state.current ? '●' : '○',
                id: m.id,
                // WHERE the row came from — a model the endpoint reported and one
                // the preset suggested are not the same claim.
                source: m.source,
              })}
            </Text>
          )
        })
      )}

      {state.notice ? (
        <Box marginTop={1}>
          <Text
            color={
              /cannot|no |did not|unreachable|refused/i.test(state.notice) ? theme.err : theme.warn
            }
          >
            {' '.repeat(COLS.cursor) + state.notice}
          </Text>
        </Box>
      ) : null}
    </Box>
  )
}
