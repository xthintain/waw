import { Box, Text } from 'ink'
import { COLS, at, providerRow } from '../config/panel-columns.js'
import { filterProviders, providerChoices } from '../config/provider-choices.js'
import { theme } from '../theme.js'

/**
 * Frame C — the "add a provider" screen (design board, frame C).
 *
 * One picker over two sources, on ONE cursor: the presets on top, the one-line grammar
 * underneath. Picking fills id · endpoint · wire format · model at once, because those
 * four are what a README otherwise makes you copy by hand; a typed line covers the
 * provider no preset knows about.
 *
 * THE ROWS ARE RENDERED AS ONE STRING EACH, never as sibling `<Text>` cells. Ink lays
 * siblings out as flex items and trims their surrounding whitespace, so the padding
 * computed by `panel-columns` was being eaten between cells and every column drifted
 * (measured: the host landed at 22/17/20 instead of 36). A row is a table line, and a
 * table line has to be one string — the same conclusion the tool row reached for its
 * own reasons.
 *
 * Purely presentational: the reducer owns the query, the cursor and the pick.
 */
export function ProviderPicker({
  query = '',
  cursor = 0,
  /** Set when a typed line was refused — shown under the line, with the rule. */
  notice = null,
}: {
  query?: string
  cursor?: number
  notice?: string | null
}) {
  const shown = filterProviders(providerChoices(), query)
  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text color={theme.dim}>
          {' '.repeat(COLS.label) + at(COLS.value, 'filter', COLS.label)}
        </Text>
        <Text color={theme.accent}>{'› '}</Text>
        <Text color={theme.ink}>{query}</Text>
        {query ? <Text color={theme.accent}>▊</Text> : null}
      </Text>

      {shown.length === 0 ? (
        <Text color={theme.dim}>
          {' '.repeat(COLS.label) + '(no preset matches — type a line below)'}
        </Text>
      ) : (
        shown.map((c, i) => (
          <Row
            key={c.id}
            text={providerRow({
              marker: i === cursor ? '›' : ' ',
              id: c.label,
              host: c.host,
              wire: c.wireFormat,
              model: c.needsBaseUrl ? 'needs a URL' : '',
            })}
            selected={i === cursor}
            needsUrl={c.needsBaseUrl === true}
          />
        ))
      )}

      <Box marginTop={1} flexDirection="column">
        <Text color={theme.dim}>
          {' '.repeat(COLS.label) + '── or type one line ' + '─'.repeat(28)}
        </Text>
        <Text color={theme.dim}>
          {' '.repeat(COLS.label) + at(COLS.value, 'id endpoint key', COLS.label) + 'wire format'}
        </Text>
        {notice ? <Text color={theme.err}>{' '.repeat(COLS.marker) + notice}</Text> : null}
      </Box>
    </Box>
  )
}

/**
 * One preset row, already laid out.
 *
 * `wrap="truncate"` because a narrow terminal must TRUNCATE a table line rather than
 * fold it: a wrapped row would put half a provider on the next line and destroy the
 * columns the string was built to hold.
 */
function Row({ text, selected, needsUrl }: { text: string; selected: boolean; needsUrl: boolean }) {
  // ONE string, one <Text>: see the note at the top — padding cannot survive being
  // split across nodes, so the row is coloured as a whole.
  return (
    <Text wrap="truncate" color={selected ? theme.accent : theme.dim} bold={selected}>
      {needsUrl ? text.replace('needs a URL', '') + 'needs a URL' : text}
    </Text>
  )
}
