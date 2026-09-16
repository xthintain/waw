import { Box, Text } from 'ink'
import { pct } from '../lib/format.js'

export interface ChipProps {
  icon: string
  label: string
  value: string
  active?: boolean
}

/**
 * A measured top-bar chip: icon · dim label · inked value.
 *
 * Every text is `wrap="truncate"`: under width pressure Yoga shrinks the row's
 * children, and a wrapping Text would then fold into a second line — which both
 * mangles the text (`FileSessioToolsAgentHelp`) and silently inflates the
 * header's row count the height budget was computed against. Truncating keeps a
 * chip one row tall; the gauge, the least informative part, shrinks first.
 */
export function Chip({ icon, label, value, active }: ChipProps) {
  return (
    <Box>
      <Text color="#7FA9F0" wrap="truncate">
        {icon}{' '}
      </Text>
      <Text color="#5B6B80" wrap="truncate">
        {label}{' '}
      </Text>
      <Text color={active ? '#45E0C0' : '#D8E0EE'} bold wrap="truncate">
        {value}
      </Text>
    </Box>
  )
}

/** Context gauge: a filled bar ▓▓▓░░░ sized to the used/cap percent. */
export function Gauge({ used, cap }: { used: number; cap: number }) {
  const width = 10
  const filled = Math.round((pct(used, cap) / 100) * width)
  return (
    <Text color="#45E0C0" wrap="truncate">
      {'▓'.repeat(filled)}
      {'░'.repeat(width - filled)}
    </Text>
  )
}

/** Git branch chip with a dirty marker. */
export function BranchChip({ branch, dirty }: { branch: string; dirty: boolean }) {
  return (
    <Box>
      <Text color="#7FA9F0" wrap="truncate">
        ⑂{' '}
      </Text>
      <Text color="#5B6B80" wrap="truncate">
        branch{' '}
      </Text>
      <Text color="#D8E0EE" bold wrap="truncate">
        {branch}
      </Text>
      <Text color={dirty ? '#F5B942' : '#4ADE80'} wrap="truncate">
        {' '}
        {dirty ? '●' : '○'}
      </Text>
    </Box>
  )
}
