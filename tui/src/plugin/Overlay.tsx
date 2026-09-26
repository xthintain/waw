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
  hints = [],
  navigate = true,
  children,
}: {
  title: string
  plugin: string
  lifecycle: PluginLifecycle
  pids: number[]
  /**
   * Extra keys THIS surface owns, shown beside the shared navigation hints.
   *
   * The footer is the only place a key can be discovered, so a surface with
   * bindings of its own has to declare them — the registry's management keys are
   * useless if the screen never mentions them.
   */
  hints?: { keys: string; label: string }[]
  /**
   * Whether this surface has rows to move through. `false` drops the arrow-key
   * hint — a read-only list has no cursor, and the footer advertising a key that
   * does nothing is the same lie as an unbound management key, just quieter.
   */
  navigate?: boolean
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
        <Box gap={2}>
          {hints.map((h) => (
            <Text key={h.keys} color="#5B6B80">
              <Text color="#45E0C0">{h.keys}</Text> {h.label}
            </Text>
          ))}
          {navigate ? (
            <Text color="#5B6B80">
              <Text color="#45E0C0">↑↓</Text> navigate
            </Text>
          ) : null}
        </Box>
      </Box>
    </Box>
  )
}
