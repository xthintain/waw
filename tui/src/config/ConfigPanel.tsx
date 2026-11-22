import { Box, Text } from 'ink'
import { COLS, providerRow, row, rowWithRight } from './panel-columns.js'
import { isDirty, rows } from './panel-state.js'
import type { PanelRow, PanelState } from './panel-state.js'
import { ProviderPicker } from './ProviderPicker.js'
import { theme } from '../theme.js'

/**
 * The `/config` panel (design board frames A, B and D).
 *
 * Two timing groups, because that is the one thing a config screen in a live session
 * cannot leave unsaid: what is in force NOW (shell, body leading, palette) and what
 * lands on the NEXT TURN (the provider, the compaction policy). Every row sits under
 * one of them.
 *
 * Every line is built as ONE string by `panel-columns`, never as sibling `<Text>`
 * cells: Ink trims the whitespace between nodes, so padding assembled from parts is
 * silently eaten and the columns drift (measured — see the note in ProviderPicker).
 * Colour therefore rides on whole lines; the accent marks the cursor by making the
 * MARKER and the row it is on legible, not by repainting individual cells.
 *
 * Purely presentational: the panel state, the cursor and every decision live in
 * `panel-state` / `panel-keys`, which the App dispatches into.
 */
export function ConfigPanel({ state }: { state: PanelState }) {
  if (state.picker) {
    return (
      <Box flexDirection="column">
        <Heading title="config — add a provider" />
        <ProviderPicker
          query={state.picker.query}
          cursor={state.picker.cursor}
          notice={state.picker.notice}
        />
      </Box>
    )
  }

  const all = rows(state)
  /** The drawn row's index among the ACTABLE rows — the cursor addresses those only. */
  let actIndex = -1

  return (
    <Box flexDirection="column">
      <Heading title="config" dirty={isDirty(state)} />

      {all.map((r, i) => {
        if (r.kind === 'section') return <Section key={`s${i}`} label={r.label} />
        actIndex += 1
        return <Line key={`r${i}`} r={r} selected={actIndex === state.cursor} />
      })}

      {/* The API key belongs to the DRAFT's provider, so it moves with a switch — that
          is the whole reason it is drawn from state rather than from the config file. */}

      {state.notice ? (
        <Box marginTop={1}>
          <Text color={isRefusal(state.notice) ? theme.err : theme.ok}>
            {' '.repeat(COLS.cursor) + state.notice}
          </Text>
        </Box>
      ) : null}

      <Footer state={state} />
    </Box>
  )
}

/** A refusal and a confirmation both live in `notice`; only the tone tells them apart. */
function isRefusal(notice: string): boolean {
  return /cannot|not |unknown|no |nothing|already/.test(notice)
}

function Heading({ title, dirty = false }: { title: string; dirty?: boolean }) {
  return (
    <Box marginBottom={1}>
      <Text color={theme.think}>{'◇ '}</Text>
      <Text bold color={theme.ink}>
        {title}
      </Text>
      {dirty ? <Text color={theme.warn}>{'  1 changed'}</Text> : null}
    </Box>
  )
}

function Section({ label }: { label: string }) {
  return <Text color={theme.dim}>{' '.repeat(COLS.cursor) + label}</Text>
}

/** One row of the panel: a setting, or a provider. Both are single strings. */
function Line({ r, selected }: { r: PanelRow; selected: boolean }) {
  if (r.kind === 'section') return <Section label={r.label} />

  if (r.kind === 'provider') {
    // The provider row reuses the table's own columns, so the list lines up with
    // itself and with the settings above it.
    const text = providerRow({
      marker: selected ? '›' : r.active ? '●' : '○',
      id: r.id,
      host: '',
      wire: '',
      model: r.was ? '· was' : '',
    })
    return (
      <Text wrap="truncate" color={r.active ? theme.ok : theme.dim} bold={selected}>
        {text}
      </Text>
    )
  }

  const s = r.setting
  const line = s.from === 'env' ? rowWithRight(s.label, s.value, 'env') : row(s.label, s.value)
  const marker = selected ? '› ' : '  '
  return (
    <Text wrap="truncate">
      <Text color={theme.accent}>{' '.repeat(COLS.cursor) + marker}</Text>
      <Text color={selected ? theme.accent : theme.ink} bold={selected}>
        {line.slice(COLS.cursor)}
      </Text>
    </Text>
  )
}

/**
 * The panel's own footer carries only what the overlay chrome cannot know: WHEN
 * a change lands. The key hints moved to the overlay footer, where every surface
 * declares its bindings once — the panel used to repeat `esc close` that the
 * chrome already showed, two rows apart.
 */
function Footer({ state }: { state: PanelState }) {
  if (!isDirty(state)) return null
  return (
    <Box marginTop={1}>
      <Text color={theme.warn}>
        {' '.repeat(COLS.cursor) + 'next turn: provider · now: settings'}
      </Text>
    </Box>
  )
}
