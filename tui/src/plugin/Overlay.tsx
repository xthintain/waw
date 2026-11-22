import { Box, Text } from 'ink'
import type { ReactNode } from 'react'
import type { PluginLifecycle } from './model.js'
import { LifecyclePill } from './Lifecycle.js'
import { fitFromLeft } from '../lib/fit-left.js'
import { strWidth } from '../lib/ea-width.js'
import { theme } from '../theme.js'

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
  rows,
  columns,
  closeLabel = 'close',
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
  /**
   * Terminal height. The overlay REPLACES the frame, so it has to own the whole
   * height: without it a long list (`/tools` has 147 rows) simply printed past
   * the bottom, and the rows that fell outside the terminal were repainted over
   * the footer — the list and `esc close` ended up on the same line.
   */
  rows?: number
  /** Terminal width. Undefined (pipe / harness) ⇒ every hint is drawn. */
  columns?: number
  /**
   * What `esc` does here. Not always "close": the add-a-server line cancels,
   * and the plugin help goes BACK to the registry it was opened from.
   */
  closeLabel?: string
  children: ReactNode
}) {
  // The footer is ONE row at any width. Two `space-between` clusters wrapped as
  // they ran out of columns, and Ink's wrap interleaved them glyph by glyph
  // (`esc cloenter d x r a addh`) — the hints became unreadable exactly where
  // the screen was already small. Hints now degrade from the right instead,
  // keeping `esc close` and `↑↓ navigate` for last.
  const hintWidth = (h: { keys: string; label: string }) => strWidth(h.keys) + 1 + strWidth(h.label)
  const right = [...hints, ...(navigate ? [{ keys: '↑↓', label: 'navigate' }] : [])]
  const leftWidth = 3 + 1 + strWidth(closeLabel)
  const budget =
    columns === undefined ? Number.MAX_SAFE_INTEGER : Math.max(0, columns - 2 - leftWidth - 2)
  const kept = fitFromLeft(right, hintWidth, 2, budget)
  return (
    <Box flexDirection="column" height={rows} overflow="hidden">
      <Box justifyContent="space-between" paddingX={1} flexShrink={0}>
        <Box gap={2}>
          <Text color={theme.think}>◇</Text>
          <Text bold color={theme.ink}>
            {title}
          </Text>
          <LifecyclePill lifecycle={lifecycle} />
          {pids.length > 0 ? (
            <Text color={theme.dim}>
              pid <Text color={theme.ink}>{pids.join(',')}</Text>
            </Text>
          ) : null}
        </Box>
        <Text color={theme.dim}>{plugin}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} overflow="hidden" paddingX={1} paddingY={1}>
        {children}
      </Box>
      <Box
        justifyContent="space-between"
        paddingX={1}
        flexShrink={0}
        width={columns === undefined ? undefined : columns}
        gap={1}
      >
        <Box gap={1}>
          <Text color={theme.accent}>esc</Text>
          <Text color={theme.dim}>{closeLabel}</Text>
        </Box>
        <Box gap={2}>
          {kept.map((h) => (
            <Text key={h.keys} color={theme.dim} wrap="truncate">
              <Text color={theme.accent}>{h.keys}</Text> {h.label}
            </Text>
          ))}
        </Box>
      </Box>
    </Box>
  )
}
