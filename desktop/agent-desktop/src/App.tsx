import { useEffect, useSyncExternalStore, type CSSProperties } from 'react'
import { CommandPalette } from './command/CommandPalette'
import { HostStatusBar } from './agent/HostStatusBar'
import { BackgroundTaskPanel } from './components/BackgroundTaskPanel'
import { NoticeBar } from './components/NoticeBar'
import { Dialogs } from './components/Dialogs'
import { NodeTreeWorkspace } from './overlays/nodetree/NodeTreeWorkspace'
import { ParallelPanel } from './overlays/ParallelPanel'
import { ChatPage } from './main/ChatPage'
import { SidePaneRail } from './main/SidePaneRail'
import { Stage } from './main/Stage'
import { startAppearanceSync } from './settings/apply-appearance'
import { DEFAULT_WALLPAPER_OPACITY, normalizeWallpaperOpacity } from './plugin/background-selection'
import { ColumnResizer } from './shell/ColumnResizer'
import {
  fitPaneWidth,
  fitSidebarWidth,
  getLayoutPrefs,
  setLayoutPrefs,
  setSidebarCollapsed,
  SIDEBAR_COLLAPSE_AT,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  subscribeLayoutPrefs,
} from './shell/layout-prefs'
import { TitleBar } from './shell/TitleBar'
import { useViewportWidth } from './shell/use-viewport-width'
import { FocusSidebar } from './sidebar/FocusSidebar'
import { PluginOverlays } from './sidebar/PluginSlot'
import { StandardSidebar } from './sidebar/StandardSidebar'
import { getTreeVersion, nodeTreeUi, subscribeTree } from './agent/tree-store'
import { requestPaneTab, type PaneTab } from './agent/pane-tab-store'
import { getPluginSurfaces } from './plugin/registry'
import { useDesktop } from './store'
import { UiSlot } from './plugin/UiSlot'
import type { Surface } from './types'

/** Sidebar divider + card margins + the chat card's own inline padding. */
const SHELL_CHROME = 68

export function App() {
  const { state, dispatch, setMode } = useDesktop()
  useEffect(() => startAppearanceSync(), [])
  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (!state.background) {
      root.style.removeProperty('--waw-wallpaper-opacity')
      return
    }
    const opacity = normalizeWallpaperOpacity(state.background.opacity) ?? DEFAULT_WALLPAPER_OPACITY
    root.style.setProperty('--waw-wallpaper-opacity', String(opacity))
  }, [state.background])
  // A plugin pane asks the shell to reveal it (mode dock, command, slash).
  // Standard mode opens the right rail on that tab; focus mode switches to the
  // matching stage tab when one exists.
  useEffect(() => {
    const onOpenPane = (event: Event) => {
      const paneId = (event as CustomEvent<{ paneId?: string }>).detail?.paneId
      if (!paneId || !paneId.startsWith('pane:')) return
      const surfaceId = `plugin:${paneId.slice('pane:'.length)}` as Surface
      const hasSurface = getPluginSurfaces().some((item) => item.id === surfaceId)
      if (state.mode === 'focus' && hasSurface) {
        dispatch({
          type: 'active-surface',
          sessionId: state.activeSessionId,
          surface: surfaceId,
        })
        return
      }
      if (state.mode === 'focus') setMode('standard')
      dispatch({ type: 'side-pane', open: true })
      requestPaneTab(state.activeSessionId, paneId as PaneTab)
    }
    window.addEventListener('waw-open-pane', onOpenPane)
    return () => window.removeEventListener('waw-open-pane', onOpenPane)
  }, [state.mode, state.activeSessionId, dispatch, setMode])
  // Subscribed by version: `nodeTreeUi()` returns a fresh object, which
  // `useSyncExternalStore` would read as "changed" on every render.
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  const treeUi = nodeTreeUi()
  const treeProject = state.projects.find((project) => project.id === treeUi.projectId)
  const panel = Boolean(treeUi.projectId && treeProject && treeUi.layout === 'panel')

  const layout = useSyncExternalStore(subscribeLayoutPrefs, getLayoutPrefs, getLayoutPrefs)
  const viewport = useViewportWidth()
  const sidebarWidth = fitSidebarWidth(layout.sidebarWidth, viewport)
  const collapsed = layout.sidebarCollapsed
  // The right rail's width is a grid track on `.standard`; the rail itself is
  // rendered beside the chat card, not inside it.
  const paneWidth = fitPaneWidth(
    layout.paneWidth,
    viewport - SHELL_CHROME,
    collapsed ? 0 : sidebarWidth,
  )
  const style = {
    '--sidebar-w': `${sidebarWidth}px`,
    '--side-pane-width': `${paneWidth}px`,
  } as CSSProperties

  const body =
    state.mode === 'focus' ? (
      <div className="focus-body" data-nodetree={panel ? 'panel' : undefined}>
        <FocusSidebar />
        <Stage />
        {panel ? <NodeTreeWorkspace compact /> : null}
      </div>
    ) : (
      <div
        className="standard"
        data-sidebar={collapsed ? 'collapsed' : 'open'}
        data-nodetree={panel ? 'panel' : undefined}
        style={style}
      >
        {collapsed ? null : (
          <>
            <StandardSidebar />
            <ColumnResizer
              label="调整侧栏宽度"
              width={sidebarWidth}
              min={SIDEBAR_MIN_WIDTH}
              max={SIDEBAR_MAX_WIDTH}
              defaultValue={SIDEBAR_DEFAULT_WIDTH}
              collapseAt={SIDEBAR_COLLAPSE_AT}
              onCollapse={() => setSidebarCollapsed(true)}
              onChange={(width) => setLayoutPrefs({ sidebarWidth: width })}
              onCommit={(width) => setLayoutPrefs({ sidebarWidth: width })}
            />
          </>
        )}
        {collapsed ? (
          <button
            type="button"
            className="sidebar-expand"
            aria-label="展开侧栏"
            title="展开侧栏（Ctrl+B）"
            onClick={() => setSidebarCollapsed(false)}
          >
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M6 3.5 10.5 8 6 12.5" />
            </svg>
          </button>
        ) : null}
        <ChatPage />
        <SidePaneRail width={paneWidth} />
        {panel ? <NodeTreeWorkspace compact /> : null}
      </div>
    )

  return (
    <UiSlot id="app">
      <div className="desk">
        <TitleBar />
        <HostStatusBar />
        <NoticeBar />
        <UiSlot id="app.body">
          <div className="desk-body">{body}</div>
        </UiSlot>
        <Dialogs />
        {treeUi.projectId && treeProject && treeUi.layout === 'full' ? (
          <NodeTreeWorkspace compact={false} />
        ) : null}
        <ParallelPanel />
        <BackgroundTaskPanel />
        <UiSlot id="plugin.overlays">
          <PluginOverlays />
        </UiSlot>
        <CommandPalette />
      </div>
    </UiSlot>
  )
}
