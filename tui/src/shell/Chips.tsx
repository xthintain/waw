import { Box, Text } from 'ink'
import { pct } from '../lib/format.js'

export interface ChipProps {
  icon: string
  label: string
  value: string
  active?: boolean
}

/** A measured top-bar chip: icon · dim label · inked value. */
export function Chip({ icon, label, value, active }: ChipProps) {
  return (
    <Box>
      <Text color="#7FA9F0">{icon} </Text>
      <Text color="#5B6B80">{label} </Text>
      <Text color={active ? '#45E0C0' : '#D8E0EE'} bold>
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
    <Text color="#45E0C0">
      {'▓'.repeat(filled)}
      {'░'.repeat(width - filled)}
    </Text>
  )
}

/** Git branch chip with a dirty marker. */
export function BranchChip({ branch, dirty }: { branch: string; dirty: boolean }) {
  return (
    <Box>
      <Text color="#7FA9F0">⑂ </Text>
      <Text color="#5B6B80">branch </Text>
      <Text color="#D8E0EE" bold>
        {branch}
      </Text>
      <Text color={dirty ? '#F5B942' : '#4ADE80'}> {dirty ? '●' : '○'}</Text>
    </Box>
  )
}
