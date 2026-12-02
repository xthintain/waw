/**
 * The right rail: 设计树 / 任务与汇报 as a full-height column at the shell's
 * edge, beside the chat card rather than inside its padding — the same measure
 * as the node-tree panel. The chat card keeps its own margins and rounded
 * corners; the rail owns the last grid column (see app-shell.css) and is
 * absent while it is closed or has nothing to show.
 */
import { useSyncExternalStore } from 'react'
import { getDesignTreeVersion, subscribeDesignTrees } from '../agent/design-tree-store'
import { getReportsVersion, subscribeReports } from '../agent/report-store'
import { getSidePaneVersion, sidePaneItems, subscribeSidePane } from '../agent/side-pane-store'
import { designTreeForSession } from '../lib/design-tree-source'
import { getPluginPanes, getPlugins, subscribePlugins } from '../plugin/registry'
import { UiSlot } from '../plugin/UiSlot'
import { ColumnResizer } from '../shell/ColumnResizer'
import {
  PANE_DEFAULT_WIDTH,
  PANE_MAX_WIDTH,
  PANE_MIN_WIDTH,
  setLayoutPrefs,
} from '../shell/layout-prefs'
import { useDesktop } from '../store'
import { SidePane } from './SidePane'

export function SidePaneRail({ width }: { width: number }) {
  const { state, session, dispatch } = useDesktop()

  // Both stores decide whether the rail has anything to show, so the divider
  // never floats beside an empty column.
  useSyncExternalStore(subscribeReports, getReportsVersion, getReportsVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  const designTree = designTreeForSession(session.id)
  const hasPanes = getPluginPanes(plugins).length > 0
  const show =
    state.sidePaneOpen && (designTree !== null || sidePaneItems(session.id).length > 0 || hasPanes)
  if (!show) return null

  return (
    <>
      <ColumnResizer
        label="调整右侧栏宽度"
        width={width}
        min={PANE_MIN_WIDTH}
        max={PANE_MAX_WIDTH}
        defaultValue={PANE_DEFAULT_WIDTH}
        invert
        onChange={(next) => setLayoutPrefs({ paneWidth: next })}
        onCommit={(next) => setLayoutPrefs({ paneWidth: next })}
      />
      <UiSlot id="chat.side-pane">
        <SidePane onClose={() => dispatch({ type: 'side-pane', open: false })} />
      </UiSlot>
    </>
  )
}
