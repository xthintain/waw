import { Box, Text } from 'ink'
import type { AppState } from '../ui-state/reducer.js'
import type { TopMetrics } from '../ui-state/model.js'
import { fmtClock, fmtRuntime, shortModel } from '../lib/format.js'
import { useClock } from '../lib/useClock.js'
import { AgentState } from './AgentState.js'
import { BranchChip, Chip, Gauge } from './Chips.js'
import { SelectionOverlay } from '../layout/SelectionOverlay.js'
import { getUI } from '../plugin/registry.js'
import { menus } from './menu.js'

interface ChipSpec {
  icon: string
  label: string
  value: string
  active: boolean
  gauge?: boolean
}

function chipSpec(id: string, m: TopMetrics): ChipSpec | null {
  switch (id) {
    case 'model':
      return { icon: '◇', label: 'model', value: shortModel(m.model), active: false }
    case 'reasoning':
      return { icon: '⚡', label: 'reasoning', value: m.reasoning, active: false }
    case 'ctx':
      return {
        icon: '▤',
        label: 'ctx',
        value: `${(m.ctxCap / 1000).toFixed(0)}k`,
        active: false,
        gauge: true,
      }
    case 'compact':
      return { icon: '⇲', label: 'compact', value: `@${m.compactAt}%`, active: false }
    case 'mm':
      return { icon: '◉', label: 'mm', value: m.mm ? 'yes' : 'no', active: m.mm }
    default:
      return null
  }
}

/**
 * The header (design board 01), compressed to two steady rows:
 *  - Row 1: menu labels + status cluster (clock · runtime · branch) on the
 *    left, the agent-state pill on the right. A menu's submenu drops into the
 *    line below only while it is open (transient).
 *  - Row 2: the metric chips in `chipOrder` (layout-reversible) + topbar
 *    plugin widgets.
 */
export function TopBar({
  state,
  closePlugin,
}: {
  state: AppState
  closePlugin?: (uiId: string) => void
}) {
  const { now, runtime } = useClock(state.startedAt)
  const m = state.metrics
  // Topbar plugin widgets: the plugin UI mounts into row2 (after the metric
  // chips). Rendered straight from its registry entry + its reported state.
  const topWidgets = Object.keys(state.topbarOn)
    .filter((id) => state.topbarOn[id])
    .map((id) => {
      const meta = state.plugins[id]
      const render = getUI(id)
      if (!meta || !render) return null
      return (
        <Box key={id} paddingRight={2}>
          {render({
            lifecycle: meta.lifecycle,
            pids: meta.pids,
            close: () => closePlugin?.(id),
          })}
        </Box>
      )
    })
    .filter((n) => n !== null)
  return (
    <Box flexDirection="column">
      {/* row1 — menu labels + status cluster + agent state */}
      <Box justifyContent="space-between" paddingX={1}>
        <Box gap={2}>
          <Box gap={1}>
            {menus.map((menu, i) => (
              <Text
                key={menu.label}
                color={i === state.menu.active ? '#45E0C0' : '#5B6B80'}
                bold={i === state.menu.active}
              >
                {menu.label}
              </Text>
            ))}
          </Box>
          <Text color="#7FA9F0">
            ◷{' '}
            <Text bold color="#D8E0EE">
              {fmtClock(new Date(now))}
            </Text>
          </Text>
          <Text color="#7FA9F0">
            ◔ <Text color="#5B6B80">runtime</Text>{' '}
            <Text bold color="#D8E0EE">
              {fmtRuntime(runtime)}
            </Text>
          </Text>
          <BranchChip branch={m.branch} dirty={m.dirty} />
        </Box>
        <AgentState state={state.agentState} />
      </Box>
      {/* transient submenu — only while a menu is open */}
      {state.menu.open && state.menu.active !== null ? (
        <Box flexDirection="column" paddingLeft={1}>
          {(menus[state.menu.active]?.items ?? []).map((it, j) => (
            <Text
              key={it.label}
              color={j === state.menu.cursor ? '#45E0C0' : '#D8E0EE'}
              bold={j === state.menu.cursor}
            >
              {j === state.menu.cursor ? '› ' : '  '}
              {it.label}
            </Text>
          ))}
        </Box>
      ) : null}
      {/* row2 — metric chips in layout-reversible order (no vertical padding,
          so the header stays a true two-line strip) */}
      <Box gap={0} paddingX={1}>
        {state.chipOrder.map((id, i) => {
          const spec = chipSpec(id, m)
          if (!spec) return null
          const focused = state.layoutMode && i === state.layoutFocus
          const chip = (
            <Box>
              <Chip icon={spec.icon} label={spec.label} value={spec.value} active={spec.active} />
              {spec.gauge ? (
                <>
                  <Text> </Text>
                  <Gauge used={m.ctxUsed} cap={m.ctxCap} />
                </>
              ) : null}
            </Box>
          )
          return (
            <Box key={id} paddingRight={2}>
              <SelectionOverlay on={focused} grabbed={state.layoutGrabbing}>
                {chip}
              </SelectionOverlay>
            </Box>
          )
        })}
        {topWidgets}
      </Box>
    </Box>
  )
}
