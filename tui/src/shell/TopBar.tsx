import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import type { AppState } from '../ui-state/reducer.js'
import { fmtClock, fmtRuntime } from '../lib/format.js'
import { useClock } from '../lib/useClock.js'
import { theme } from '../theme.js'
import { getUI } from '../plugin/registry.js'
import { menus } from './menu.js'
import { CELL_SEP, planTopbar } from './topbar-layout.js'

/**
 * The header, compressed to ONE table-like status row:
 *
 *   ◷ 12:52:27 │ ◔ runtime 00:00:07 │ ⑂ branch … │ ◇ model │ ⚡ off │ …   ✓ done
 *
 * The menu labels are not part of it — at rest they are noise — so they render
 * only while the menu bar is focused (ctrl+m) or a submenu is open, replacing
 * this row for the moment. Everything is separated by `│`, the agent-state pill
 * is anchored to the far right, and `planTopbar` decides what fits (right-most
 * drops first) AND how many rows the App reserves.
 */
export function TopBar({
  state,
  closePlugin,
  columns,
}: {
  state: AppState
  closePlugin?: (uiId: string) => void
  /** Terminal width. Undefined (pipe / harness) ⇒ draw everything. */
  columns?: number
}) {
  const { now, runtime } = useClock(state.runtimeMs, state.turnStartedAt)
  const m = state.metrics
  // What fits at this width. The App reserves its header rows from the SAME
  // plan, so the budget and the drawing can never drift apart.
  const plan = planTopbar(columns, state)

  // Topbar plugin widgets: the plugin UI mounts after the metric chips.
  // Rendered straight from its registry entry + its reported state.
  const topWidgets = Object.keys(state.topbarOn)
    .filter((id) => state.topbarOn[id])
    .map((id) => {
      const meta = state.plugins[id]
      const render = getUI(id)
      if (!meta || !render) return null
      return (
        <Box key={id}>
          {render({
            lifecycle: meta.lifecycle,
            pids: meta.pids,
            close: () => closePlugin?.(id),
          })}
        </Box>
      )
    })
    .filter((n) => n !== null)

  // ── menu mode: the labels + (while open) the submenu replace the status row ──
  if (state.menu.active !== null) {
    return (
      <Box flexDirection="column" width="100%">
        <Box gap={2} paddingX={1} width="100%">
          {menus.map((menu, i) => (
            <Text
              key={menu.label}
              color={i === state.menu.active ? '#45E0C0' : '#5B6B80'}
              bold={i === state.menu.active}
              wrap="truncate"
            >
              {menu.label}
            </Text>
          ))}
        </Box>
        {state.menu.open
          ? (menus[state.menu.active]?.items ?? []).map((it, j) => (
              <Text
                key={it.label}
                color={j === state.menu.cursor ? '#45E0C0' : '#D8E0EE'}
                bold={j === state.menu.cursor}
                wrap="truncate"
              >
                {j === state.menu.cursor ? '› ' : '  '}
                {it.label}
              </Text>
            ))
          : null}
      </Box>
    )
  }

  // ── status row: one <Text> per cell, `│` between them ──
  // The TEXT comes from the plan (measured there); only clock/runtime swap in
  // their live values, which occupy the very same `hh:mm:ss` width.
  const cellText = (key: string): string => {
    const fromPlan = plan.cells.find((c) => c.key === key)?.text ?? ''
    if (key === 'clock') return fromPlan.replace('00:00:00', fmtClock(new Date(now)))
    if (key === 'runtime') return fromPlan.replace('00:00:00', fmtRuntime(runtime))
    return fromPlan
  }
  // Layout mode still needs a focus cue on the chip being moved. The retired
  // `SelectionOverlay` wrapped the cell in a Box (flex items → chop); a focused
  // cell now reads as INVERSE, which costs no columns and no extra children.
  const focusedChip =
    state.layoutMode && state.layoutFocus !== null
      ? (state.chipOrder[state.layoutFocus] ?? null)
      : null
  const frame = (key: string, node: ReactNode): ReactNode =>
    key === focusedChip ? (
      <Text inverse bold={state.layoutGrabbing}>
        {node}
      </Text>
    ) : (
      node
    )
  const tone = (key: string, text: string): ReactNode => {
    switch (key) {
      case 'clock':
        return frame(
          key,
          <Text color="#7FA9F0">
            ◷{' '}
            <Text bold color="#D8E0EE">
              {text.slice(2)}
            </Text>
          </Text>,
        )
      case 'runtime':
        return frame(
          key,
          <Text color="#7FA9F0">
            ◔{' '}
            <Text bold color="#D8E0EE">
              {text.slice(2)}
            </Text>
          </Text>,
        )
      case 'branch':
        return frame(
          key,
          <Text>
            <Text color="#7FA9F0">⑂ </Text>
            <Text bold color="#D8E0EE">
              {m.branch}
            </Text>
            <Text color={m.dirty ? '#F5B942' : '#4ADE80'}> {m.dirty ? '●' : '○'}</Text>
          </Text>,
        )
      case 'reasoning':
        // Live request level: highlighted whenever it is not off.
        return frame(key, <Text color={m.reasoning !== 'off' ? '#45E0C0' : '#7FA9F0'}>{text}</Text>)
      case 'model':
        return frame(
          key,
          <Text>
            <Text color="#7FA9F0">◇ </Text>
            <Text bold color="#D8E0EE">
              {text.slice(2)}
            </Text>
          </Text>,
        )
      case 'mm':
        return frame(key, <Text color={m.mm ? '#45E0C0' : '#7FA9F0'}>{text}</Text>)
      default:
        return frame(key, <Text color="#7FA9F0">{text}</Text>)
    }
  }

  return (
    // `width="100%"`: Ink's Box defaults to `align-items: flex-start`, so without
    // it the row would be content-wide and the pill would never reach the edge.
    <Box paddingX={1} width="100%">
      {plan.cells.map((c, i) => (
        <Text key={c.key}>
          {i > 0 ? <Text color={theme.line2}>{CELL_SEP}</Text> : null}
          {tone(c.key, cellText(c.key))}
        </Text>
      ))}
      {topWidgets}
      {plan.state ? (
        <>
          {/* The spacer eats the slack; the pill is pinned and never shrinks. */}
          <Box flexGrow={1} />
          <Box flexShrink={0}>
            <Text
              bold
              color={
                state.agentState === 'run'
                  ? '#4ADE80'
                  : state.agentState === 'err'
                    ? '#FA6B6B'
                    : state.agentState === 'done'
                      ? '#45E0C0'
                      : '#5B6B80'
              }
            >
              {plan.state}
            </Text>
          </Box>
        </>
      ) : null}
    </Box>
  )
}
