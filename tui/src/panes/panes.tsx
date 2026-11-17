import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import type { LayoutState, PaneMeta } from '../isolated/layout-model.js'
import { getUI } from '../plugin/registry.js'
import type { MountedUI } from '../plugin/model.js'
import { ToolsShelf } from './ToolsShelf.js'
import type { ToolEntry } from '../input/toolIndex.js'
import { theme } from '../theme.js'

/** The slim icon rail on the far left (design board L3 activity bar). */
function ActivityBar() {
  const icons = ['◈', '≡', '◉', '✶']
  return (
    <Box flexDirection="column" paddingX={0}>
      {icons.map((ic, i) => (
        <Text key={ic} color={i === 0 ? theme.accent : theme.dim}>
          {ic}
        </Text>
      ))}
    </Box>
  )
}

/**
 * Body for a built-in docked pane (tools / workflow / generic placeholder).
 *
 * `tools` as a PANE is now only reachable from a hand-written `layout.json` (or a
 * plugin that mounts a panel under that id): `/tools` opens the inventory as an
 * overlay, because docking it wrote the pane into the persisted layout and made
 * the home screen open on a tool list. The branch stays so an existing layout that
 * names one still renders as a shelf rather than a placeholder.
 */
function paneBody(p: PaneMeta, tools: readonly ToolEntry[], width?: number): ReactNode {
  if (p.id === 'tools') return <ToolsShelf items={tools} width={width} />
  // A real newline, not JSX text: `<Text>a\nb</Text>` renders the two characters
  // `\` and `n` — JSX text is not a string literal, so escapes are not processed
  // and the placeholder showed its own escape to the user.
  if (p.id === 'workflow') return <Text color={theme.dim}>{'workflow graph\n(placeholder)'}</Text>
  return <Text color={theme.dim}>{`${p.title}\n— placeholder —`}</Text>
}

/** Body of a docked pane: a plugin panel UI, or the built-in fallback. */
function PaneBody({
  p,
  plugins,
  tools,
  closePlugin,
  width,
}: {
  p: PaneMeta
  plugins: Record<string, MountedUI>
  tools: readonly ToolEntry[]
  closePlugin?: (uiId: string) => void
  /** The pane's content width, from `planPanes` — what its rows must fit in. */
  width?: number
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
  return paneBody(p, tools, width)
}

function Pane({
  p,
  plugins,
  tools,
  closePlugin,
  width,
}: {
  p: PaneMeta
  plugins: Record<string, MountedUI>
  tools: readonly ToolEntry[]
  closePlugin?: (uiId: string) => void
  width?: number
}) {
  return (
    // The width is EXPLICIT, not content-sized. A pane that grows to fit its text
    // takes the room from the center, and the center's content — which is laid out
    // at a width it was told, not one it measured — then paints over the pane.
    // Fixing the box and clipping inside it is what makes the two coexist.
    <Box flexDirection="column" flexGrow={0} flexShrink={0} width={width}>
      <Text color={theme.dim} bold>
        ▐ {p.title}
      </Text>
      <PaneBody p={p} plugins={plugins} tools={tools} closePlugin={closePlugin} width={width} />
    </Box>
  )
}

/**
 * The VS Code-style dockable layout. `center` is the living stream; docked
 * panes (left / right / bottom edges) render as side panels around it, with a
 * slim activity bar when any pane is docked. Purely presentations — the
 * layout state (which panes, where) comes from `layout-model`, and the WIDTHS
 * come from `layout/plan-panes` so that the center and the panes divide the row
 * by one arithmetic instead of by whatever Yoga happens to do. Plugin panel
 * UIs mount as panes and render through their registry entry; `plugins`
 * supplies the reported lifecycle/PIDs for the plugin context.
 */
export function Panes({
  layout,
  center,
  plugins = {},
  tools = [],
  closePlugin,
  widths,
}: {
  layout: LayoutState
  center: ReactNode
  plugins?: Record<string, MountedUI>
  /** The /tools inventory, assembled by the App from the live sources. */
  tools?: readonly ToolEntry[]
  closePlugin?: (uiId: string) => void
  /**
   * Pane content widths by id, from `planPanes`. A pane with NO width here is
   * not drawn: the planner sheds side panes when the terminal cannot hold them
   * and the center, and drawing one anyway would put it in a column the row was
   * never divided to give it. `undefined` (no plan handed in) keeps the old
   * behaviour for a direct caller — every pane, sized by its content.
   */
  widths?: Record<string, number>
}) {
  const planned = (p: PaneMeta) => widths === undefined || widths[p.id] !== undefined
  const left = layout.panes.filter((p) => p.edge === 'left' && planned(p))
  const right = layout.panes.filter((p) => p.edge === 'right' && planned(p))
  // Bottom panes are NOT shed: they sit in their own row under the center, so
  // they take no columns from it and the row division has nothing to say about
  // them. (They do take ROWS the tail budget does not yet deduct — a known gap,
  // recorded rather than guessed at here.)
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
            <Pane
              p={p}
              plugins={plugins}
              tools={tools}
              closePlugin={closePlugin}
              width={widths?.[p.id]}
            />
          </Box>
        ))}
        {/* Center is a column so its child (stream / welcome card) stretches to
            the full width via the default `align-items: stretch`; a row wrapper
            would only give a content-width child, left-aligning a centered card.

            `flexBasis={0}` is load-bearing: with the default basis (`auto`) the
            center is measured at its CONTENT width — the longest unwrapped line
            — so every new, longer block of prose pushed the docked panes to the
            right (and eventually past the terminal edge). A row's share has to
            come from what is LEFT, not from what this column happens to hold.
            `minWidth={0}` stops Yoga from refusing to shrink below that content
            width for the same reason. */}
        <Box flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} flexDirection="column">
          {center}
        </Box>
        {right.map((p) => (
          <Box key={p.id} paddingLeft={1}>
            <Pane
              p={p}
              plugins={plugins}
              tools={tools}
              closePlugin={closePlugin}
              width={widths?.[p.id]}
            />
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
