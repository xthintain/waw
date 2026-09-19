import { Box, Text } from 'ink'
import type { ReactNode } from 'react'
import type { PluginLifecycle } from './model.js'
import { LifecyclePill } from './Lifecycle.js'

/**
 * Fullscreen overlay chrome — the plugin UI takes the whole terminal. The App
 * composes the body (a plugin render or the registry); this supplies the
 * header (title · lifecycle · pids · close) and the footer key hints. Since
 * Ink can't layer/dim, opening the overlay replaces the viewport.
 */
export function Overlay({
  title,
  plugin,
  lifecycle,
  pids,
  children,
}: {
  title: string
  plugin: string
  lifecycle: PluginLifecycle
  pids: number[]
  children: ReactNode
}) {
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" paddingX={1}>
        <Box gap={2}>
          <Text color="#9D8CFF">◇</Text>
          <Text bold color="#D8E0EE">
            {title}
          </Text>
          <LifecyclePill lifecycle={lifecycle} />
          {pids.length > 0 ? (
            <Text color="#5B6B80">
              pid <Text color="#D8E0EE">{pids.join(',')}</Text>
            </Text>
          ) : null}
        </Box>
        <Text color="#5B6B80">{plugin}</Text>
      </Box>
      <Box flexGrow={1} paddingX={1} paddingY={1}>
        {children}
      </Box>
      <Box justifyContent="space-between" paddingX={1}>
        <Box gap={2}>
          <Text color="#45E0C0">esc</Text>
          <Text color="#5B6B80">close</Text>
        </Box>
        <Text color="#5B6B80">
          <Text color="#45E0C0">↑↓</Text> navigate
        </Text>
      </Box>
    </Box>
  )
}
