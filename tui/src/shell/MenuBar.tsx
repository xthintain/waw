import { Box, Text } from 'ink'
import { menus } from './menu.js'

/**
 * Interactive top menu strip. Receives the menu state from the reducer and
 * renders: the top-level labels (active underlined/accented), and — when a
 * submenu is open — its items as a drop-down list with `›` on the focused row.
 * Keyboard routing lives in the App (menuNav/menuOpen/menuMove/menuPick).
 */
export function MenuBar({
  active,
  open,
  cursor,
}: {
  active: number | null
  open: boolean
  cursor: number
}) {
  const menu = active !== null ? menus[active] : undefined
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        {menus.map((m, i) => (
          <Text key={m.label} color={i === active ? '#45E0C0' : '#5B6B80'} bold={i === active}>
            {' '}
            {m.label}
          </Text>
        ))}
      </Box>
      {menu && open ? (
        <Box flexDirection="column" paddingLeft={1}>
          {menu.items.map((it, j) => (
            <Text key={it.label} color={j === cursor ? '#45E0C0' : '#D8E0EE'} bold={j === cursor}>
              {j === cursor ? '› ' : '  '}
              {it.label}
            </Text>
          ))}
        </Box>
      ) : null}
      {active !== null && !open ? (
        <Text color="#5B6B80"> (menu — ←→ nav · enter open · esc close)</Text>
      ) : null}
    </Box>
  )
}
