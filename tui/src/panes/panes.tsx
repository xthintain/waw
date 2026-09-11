import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import type { LayoutState, PaneMeta } from '../isolated/layout-model.js'

/** The slim icon rail on the far left (design board L3 activity bar). */
function ActivityBar() {
  const icons = ['◈', '▤', '◉', '✦']
  return (
    <Box flexDirection="column" paddingX={0}>
      {icons.map((ic, i) => (
        <Text key={ic} color={i === 0 ? '#45E0C0' : '#5B6B80'}>
          {ic}
        </Text>
      ))}
    </Box>
  )
}

/** Placeholder body for a docked pane (sessions / plan / workflow / tools). */
function paneBody(p: PaneMeta): string {
  if (p.id === 'tools') return 'tool inventory\n(service TBD)'
  if (p.id === 'workflow') return 'workflow graph\n(placeholder)'
  return `${p.title}\n— placeholder —`
}

function Pane({ p }: { p: PaneMeta }) {
  return (
    <Box flexDirection="column" flexGrow={0}>
      <Text color="#5B6B80" bold>
        ▐ {p.title}
      </Text>
      <Text color="#5B6B80">{paneBody(p)}</Text>
    </Box>
  )
}

/**
 * The VS Code-style dockable layout. `center` is the living stream; docked
 * panes (left / right / bottom edges) render as side panels around it, with a
 * slim activity bar when any pane is docked. Purely presentations — the
 * layout state (which panes, where) comes from `layout-model`.
 */
export function Panes({ layout, center }: { layout: LayoutState; center: ReactNode }) {
  const left = layout.panes.filter((p) => p.edge === 'left')
  const right = layout.panes.filter((p) => p.edge === 'right')
  const bottom = layout.panes.filter((p) => p.edge === 'bottom')
  const has = left.length > 0 || right.length > 0 || bottom.length > 0
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        {has ? (
          <Box>
            <ActivityBar />
            <Text> </Text>
          </Box>
        ) : null}
        {left.map((p) => (
          <Box key={p.id} paddingRight={1}>
            <Pane p={p} />
          </Box>
        ))}
        <Box flexGrow={1}>{center}</Box>
        {right.map((p) => (
          <Box key={p.id} paddingLeft={1}>
            <Pane p={p} />
          </Box>
        ))}
      </Box>
      {bottom.map((p) => (
        <Box key={p.id}>
          <Pane p={p} />
        </Box>
      ))}
    </Box>
  )
}
