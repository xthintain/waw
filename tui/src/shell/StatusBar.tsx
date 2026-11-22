import { Box, Text } from 'ink'
import type { AgentState } from '../ui-state/model.js'
import { commands } from '../slash/index.js'
import { fitFromLeft, usedWidth } from '../lib/fit-left.js'
import { strWidth } from '../lib/ea-width.js'
import { theme } from '../theme.js'

/** `enter send` never shrinks — it is the one hint needed before typing. */
const ENTER_HINT = 'enter send'
const ROW_PAD = 2 // paddingX={1}
const CLUSTER_GAP = 2
/** Below this many free columns the command roster is not worth its `…`. It is
 * generous on purpose: a roster sized to *just* fit gets pressed against
 * `enter send` and squeezes the row's gap away, which reads as broken. */
const ROSTER_MIN = 12
/** The roster's own `paddingRight`, plus a column of slack for the row gap. */
const ROSTER_OVERHEAD = 3

type RightKey = 'state' | 'thinking' | 'reasoning' | 'layout'

/**
 * Bottom shortcut bar (design board 01). Reflects the real mode: plain input,
 * layout mode, or a floating palette — so it is never stale decoration.
 *
 * Like the header, the plain-input row degrades right-to-left: the right-hand
 * key hints drop one by one (layout first), then the command roster, leaving
 * `enter send` as the last thing standing. Without that, a narrow terminal had
 * the fixed-width right cluster squeeze `enter send` off the row entirely and
 * push the line past the terminal width.
 */
export function StatusBar({
  agentState,
  layoutMode,
  grabbing,
  palette,
  thinkFocus = false,
  hasThinking = false,
  columns,
  scrollRows = 0,
}: {
  agentState: AgentState
  layoutMode: boolean
  grabbing: boolean
  palette: string | null
  /** The thinking pager owns the navigation keys (expanded window). */
  thinkFocus?: boolean
  /** The stream contains at least one thinking segment worth opening. */
  hasThinking?: boolean
  /** Terminal width. Undefined (pipe / harness) ⇒ show everything. */
  columns?: number
  /** Visual rows the body viewport is scrolled back from the live tail. */
  scrollRows?: number
}) {
  let left = null
  let right = null
  const width = columns ?? Number.MAX_SAFE_INTEGER
  if (layoutMode) {
    // The left cluster already names `esc exit`; repeating it on the right was
    // noise, and at narrow widths the duplicate was the first thing to collide.
    left = (
      <Text color={theme.accent} wrap="truncate">
        {width < 44
          ? `layout${grabbing ? ' · dragging' : ''} · enter · esc`
          : `layout${grabbing ? ' · dragging' : ''} ←→ move · enter grab · esc exit`}
      </Text>
    )
  } else if (palette) {
    // Slash mode advertises tab-completion (the slash module's contract). On a
    // narrow terminal the full sentence truncates mid-word; the short form keeps
    // every key that still works.
    const short =
      width < 40
        ? `${palette} ↑↓ · enter · esc`
        : width < 68
          ? `${palette} palette ↑↓ · enter · esc`
          : `${palette} palette ↑↓ filter · enter pick${
              palette === '/' ? ' · tab complete' : ''
            } · esc close`
    left = (
      <Text color={theme.accent} wrap="truncate">
        {short}
      </Text>
    )
  } else if (thinkFocus) {
    // The pager owns the navigation keys: the bar says so, like layout/palette.
    left = (
      <Text color={theme.accent} wrap="truncate">
        thinking ↑↓ line · pgup/pgdn page · home/end jump
      </Text>
    )
    right = (
      <Text>
        <Text color={theme.accent}>esc</Text> collapse
      </Text>
    )
  } else {
    // Right cluster: dropped from the right when the width runs out. Its widths
    // are the rendered strings, measured with the same helper the header uses.
    const rightKeys: RightKey[] = ['state', 'reasoning', 'layout']
    if (hasThinking) rightKeys.splice(1, 0, 'thinking')
    const rightWidth = (k: RightKey) =>
      strWidth(
        k === 'state'
          ? agentState
          : k === 'thinking'
            ? 'ctrl+e thinking'
            : k === 'reasoning'
              ? 'ctrl+r reasoning'
              : 'ctrl+shift+l layout',
      )
    // What is left for the right cluster once `enter send` and its gap are paid.
    const rightBudget =
      (columns ?? Number.MAX_SAFE_INTEGER) - ROW_PAD - strWidth(ENTER_HINT) - CLUSTER_GAP
    const kept = fitFromLeft(rightKeys, rightWidth, CLUSTER_GAP, rightBudget)
    // The roster earns its place only with room to show more than `…`.
    const rosterRoom =
      (columns ?? Number.MAX_SAFE_INTEGER) -
      ROW_PAD -
      strWidth(ENTER_HINT) -
      CLUSTER_GAP -
      usedWidth(kept, rightWidth, CLUSTER_GAP) -
      CLUSTER_GAP

    left = (
      <Box gap={2} flexShrink={1}>
        {/* `enter send` must survive any width: it is the one hint the user
            needs before typing, so it never shrinks. */}
        <Box flexShrink={0}>
          <Text>
            <Text color={theme.accent}>enter</Text> send
          </Text>
        </Box>
        {/* The command roster is a discovery aid, never a layout liability. It
            truncates (`…`) instead of wrapping: a wrapped footer would both
            split `enter send` across two lines and eat the row budget the
            stream was clipped against, so the frame would overflow. The right
            padding buys the gap that a truncated roster needs — when the row is
            over budget Yoga packs it edge to edge, leaving `space-between`
            nothing to distribute. */}
        {scrollRows > 0 ? (
          // While browsing history the roster gives way to the one hint that
          // matters: where you are and how to get back. Scrolling with no
          // feedback is what made the old paging feel broken.
          // The long form truncates at 100 columns and its `…` lands flush
          // against the agent state, reading as one word (`end …done`). The
          // short form fits where the roster used to, and the reserved trailing
          // column keeps the `…` apart from the state even when it does clip.
          <Box paddingRight={1}>
            <Text color={theme.warn} wrap="truncate">
              {(columns ?? Number.MAX_SAFE_INTEGER) < 120
                ? `↑ history ${scrollRows} · `
                : `↑ history · ${scrollRows} rows · `}
              <Text color={theme.accent}>end</Text>
              {(columns ?? Number.MAX_SAFE_INTEGER) < 120 ? ' live' : ' back to live'}
            </Text>
          </Box>
        ) : rosterRoom - ROSTER_OVERHEAD >= ROSTER_MIN ? (
          <Box flexShrink={1} paddingRight={2}>
            <Text color={theme.dim} wrap="truncate">
              {commands.map((c) => `/${c.name}`).join(' ')}
            </Text>
          </Box>
        ) : null}
      </Box>
    )
    right = (
      <Box gap={2} flexShrink={0}>
        {kept.map((k) =>
          k === 'state' ? (
            <Text key={k} color={theme.dim}>
              {agentState}
            </Text>
          ) : k === 'thinking' ? (
            <Text key={k}>
              <Text color={theme.accent}>ctrl+e</Text> thinking
            </Text>
          ) : k === 'reasoning' ? (
            <Text key={k}>
              <Text color={theme.accent}>ctrl+r</Text> reasoning
            </Text>
          ) : (
            <Text key={k}>
              <Text color={theme.accent}>ctrl+shift+l</Text> layout
            </Text>
          ),
        )}
      </Box>
    )
  }
  return (
    // An explicit flexible spacer, not `justifyContent="space-between"`: the
    // latter silently leaves NO gap once the two clusters are close to the row
    // width (the row then reads as `enter senddone`). The spacer is the flexible
    // element, so it eats exactly the slack that exists and collapses to nothing
    // when there is none.
    // `width="100%"` because Ink's Box defaults to `align-items: flex-start`:
    // without it the row is only as wide as its content, the spacer below has
    // nothing to expand into, and the two clusters end up glued together
    // (`enter senddone`). `gap` covers the other way that happens: a truncated
    // left cluster ends in `…`, and at zero slack it landed on the state word
    // (`end …done`), so a column of air is kept between the clusters.
    <Box paddingX={1} width="100%">
      {left}
      <Box flexGrow={1} />
      {right}
    </Box>
  )
}
