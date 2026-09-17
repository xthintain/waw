import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import type { LayoutState, PaneMeta } from '../isolated/layout-model.js'
import { getUI } from '../plugin/registry.js'
import type { MountedUI } from '../plugin/model.js'
import { ToolsShelf } from './ToolsShelf.js'
import type { ToolEntry } from '../input/toolIndex.js'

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

/** Body for a built-in docked pane (tools / workflow / generic placeholder). */
function paneBody(p: PaneMeta, tools: readonly ToolEntry[]): ReactNode {
  if (p.id === 'tools') return <ToolsShelf items={tools} />
  // A real newline, not JSX text: `<Text>a\nb</Text>` renders the two characters
  // `\` and `n` — JSX text is not a string literal, so escapes are not processed
  // and the placeholder showed its own escape to the user.
  if (p.id === 'workflow') return <Text color="#5B6B80">{'workflow graph\n(placeholder)'}</Text>
  return <Text color="#5B6B80">{`${p.title}\n— placeholder —`}</Text>
}

/** Body of a docked pane: a plugin panel UI, or the built-in fallback. */
function PaneBody({
  p,
  plugins,
  tools,
  closePlugin,
}: {
  p: PaneMeta
  plugins: Record<string, MountedUI>
  tools: readonly ToolEntry[]
  closePlugin?: (uiId: string) => void
}) {
  const render = getUI(p.id)
  const meta = plugins[p.id]
  if (render && meta) {
    return (
      <>
        {render({ lifecycle: meta.lifecycle, pids: meta.pids, close: () => closePlugin?.(p.id) })}
      </>
    )
  }
  return paneBody(p, tools)
}

function Pane({
  p,
  plugins,
  tools,
  closePlugin,
}: {
  p: PaneMeta
  plugins: Record<string, MountedUI>
  tools: readonly ToolEntry[]
  closePlugin?: (uiId: string) => void
}) {
  return (
    <Box flexDirection="column" flexGrow={0}>
      <Text color="#5B6B80" bold>
        ▐ {p.title}
      </Text>
      <PaneBody p={p} plugins={plugins} tools={tools} closePlugin={closePlugin} />
    </Box>
  )
}

/**
 * The VS Code-style dockable layout. `center` is the living stream; docked
 * panes (left / right / bottom edges) render as side panels around it, with a
 * slim activity bar when any pane is docked. Purely presentations — the
 * layout state (which panes, where) comes from `layout-model`. Plugin panel
 * UIs mount as panes and render through their registry entry; `plugins`
 * supplies the reported lifecycle/PIDs for the plugin context.
 */
export function Panes({
  layout,
  center,
  plugins = {},
  tools = [],
  closePlugin,
}: {
  layout: LayoutState
  center: ReactNode
  plugins?: Record<string, MountedUI>
  /** The /tools inventory, assembled by the App from the live sources. */
  tools?: readonly ToolEntry[]
  closePlugin?: (uiId: string) => void
}) {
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
            <Pane p={p} plugins={plugins} tools={tools} closePlugin={closePlugin} />
          </Box>
        ))}
        {/* Center is a column so its child (stream / welcome card) stretches to
            the full width via the default `align-items: stretch`; a row wrapper
            would only give a content-width child, left-aligning a centered card. */}
        <Box flexGrow={1} flexDirection="column">
          {center}
        </Box>
        {right.map((p) => (
          <Box key={p.id} paddingLeft={1}>
            <Pane p={p} plugins={plugins} tools={tools} closePlugin={closePlugin} />
          </Box>
        ))}
      </Box>
      {bottom.map((p) => (
        <Box key={p.id}>
          <Pane p={p} plugins={plugins} tools={tools} closePlugin={closePlugin} />
        </Box>
      ))}
    </Box>
  )
}
