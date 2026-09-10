import { Box, Text } from 'ink'
import type { AppState } from '../ui-state/reducer.js'
import { fmtClock, fmtRuntime, shortModel } from '../lib/format.js'
import { useClock } from '../lib/useClock.js'
import { AgentState } from './AgentState.js'
import { BranchChip, Chip, Gauge } from './Chips.js'

/**
 * The top UI framework (design board 01). Two rows:
 *  row1 — clock + branch (workspace identity, left) · agent-state (right)
 *  row2 — metric chips spread on the measured grid (model · reasoning · ctx · compact · mm)
 */
export function TopBar({ state, width }: { state: AppState; width?: number }) {
  const { now, runtime } = useClock(state.startedAt)
  const m = state.metrics
  return (
    <Box flexDirection="column">
      {/* row1 */}
      <Box justifyContent="space-between" paddingX={1}>
        <Box gap={2}>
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
      {/* row2 — metric chips, spread */}
      <Box justifyContent="space-between" paddingX={1} paddingY={1}>
        <Chip icon="◇" label="model" value={shortModel(m.model)} />
        <Chip icon="⚡" label="reasoning" value={m.reasoning} />
        <Box>
          <Chip icon="▤" label="ctx" value={String(m.ctxCap / 1000) + 'k'} />
          <Text> </Text>
          <Gauge used={m.ctxUsed} cap={m.ctxCap} />
        </Box>
        <Chip icon="⇲" label="compact" value={`@${m.compactAt}%`} />
        <Chip icon="◉" label="mm" value={m.mm ? 'yes' : 'no'} active={m.mm} />
      </Box>
      <Text color="#1B2536">{'─'.repeat(width ?? 60)}</Text>
    </Box>
  )
}
