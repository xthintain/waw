import { Box, Text } from 'ink'
import type { MountedUI } from './model.js'
import { LifecyclePill } from './Lifecycle.js'

/**
 * The `/plugins` registry (design board 06) — the ecosystem at a glance. It
 * tallies what each mounted UI reports: lifecycle, slot, and owned PIDs.
 * Purely presentational; the reducer owns the cursor via registryMove/Enter.
 */
export function PluginRegistry({
  plugins,
  cursor,
}: {
  plugins: Record<string, MountedUI>
  cursor: number
}) {
  const items = Object.values(plugins)
  return (
    <Box flexDirection="column">
      <Text color="#5B6B80">plugins — the host renders what each plugin reports</Text>
      {items.length === 0 ? (
        <Text color="#5B6B80"> (no plugins mounted)</Text>
      ) : (
        items.map((m, i) => (
          <Box key={m.uiId}>
            <Text color={i === cursor ? '#45E0C0' : '#5B6B80'}>{i === cursor ? '› ' : '  '}</Text>
            <Text color={i === cursor ? '#45E0C0' : '#D8E0EE'} bold={i === cursor}>
              {m.plugin}
            </Text>
            <Text color="#5B6B80">
              {' '}
              {m.title} [{m.slot}]
            </Text>
            <LifecyclePill lifecycle={m.lifecycle} />
            {m.pids.length > 0 ? (
              <Text color="#5B6B80">
                {' '}
                pid <Text color="#D8E0EE">{m.pids.join(',')}</Text>
              </Text>
            ) : null}
          </Box>
        ))
      )}
    </Box>
  )
}
