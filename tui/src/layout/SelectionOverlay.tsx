import type { ReactNode } from 'react'
import { Box, Text } from 'ink'

/**
 * The layout-mode selection frame. Ink has no absolute positioning, so the
 * "teal selframe + 8 handles" of the design board is approximated by a rounded
 * teal border around the focused chrome element. When grabbed, the border is
 * solid and a small `⣿` grab marker shows; when just focused, it is dashed-ish
 * via a dimmer color.
 */
export function SelectionOverlay({
  children,
  on,
  grabbed,
}: {
  children: ReactNode
  on: boolean
  grabbed: boolean
}) {
  if (!on) return <>{children}</>
  return (
    <Box borderStyle="round" borderColor="#45E0C0" paddingX={1}>
      <Box>
        {children}
        <Box>
          <Text>{grabbed ? '⣿' : '⸙'}</Text>
        </Box>
      </Box>
    </Box>
  )
}
