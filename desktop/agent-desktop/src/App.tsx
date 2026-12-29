import { useEffect, useSyncExternalStore } from 'react'
import { CommandPalette } from './command/CommandPalette'
import { HostStatusBar } from './agent/HostStatusBar'
import { BackgroundTaskPanel } from './components/BackgroundTaskPanel'
import { NoticeBar } from './components/NoticeBar'
import { Dialogs } from './components/Dialogs'
import { BrandMenuPopover } from './overlays/brand/BrandMenuPopover'
import { CapabilitiesCenter } from './overlays/capabilities/CapabilitiesCenter'
import { CapabilitiesPopover } from './overlays/capabilities/CapabilitiesPopover'
import { NodeTreeWorkspace } from './overlays/nodetree/NodeTreeWorkspace'
import { ParallelPanel } from './overlays/ParallelPanel'
import { DesignTreeStage } from './overlays/tasks/DesignTreeStage'
import { TasksCenter } from './overlays/tasks/TasksCenter'
import { TasksPopover } from './overlays/tasks/TasksPopover'
import { WallpaperPopover } from './overlays/wallpaper/WallpaperPopover'
import { WallpaperWorkshop } from './overlays/wallpaper/WallpaperWorkshop'
import { WorkspaceCenter } from './overlays/workspace/WorkspaceCenter'
import { WorkspacePopover } from './overlays/workspace/WorkspacePopover'
import { ChatPage } from './main/ChatPage'
import { Stage } from './main/Stage'
import { startAppearanceSync } from './settings/apply-appearance'
import { TitleBar } from './shell/TitleBar'
import { FocusSidebar } from './sidebar/FocusSidebar'
import { PluginOverlays } from './sidebar/PluginSlot'
import {
  getHolographicUi,
  getHolographicUiVersion,
  openPopover,
  subscribeHolographicUi,
} from './agent/holographic-ui-store'
import { getTreeVersion, nodeTreeUi, subscribeTree } from './agent/tree-store'
import { requestPaneTab, type PaneTab } from './agent/pane-tab-store'
import { getPluginSurfaces } from './plugin/registry'
import { useDesktop } from './store'
import { UiSlot } from './plugin/UiSlot'
import type { Surface } from './types'

export function App() {
  const { state, dispatch, setMode } = useDesktop()
  useEffect(() => startAppearanceSync(), [])
  // A plugin pane asks the shell to reveal it (mode dock, command, slash).
  // Standard mode opens the contextual tasks popover on that tab; focus mode
  // switches to the matching stage tab when one exists.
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
      openPopover('tasks')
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

  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const workspaceDocked = getHolographicUi().workspaceLayout === 'sidebar'

  const body =
    state.mode === 'focus' ? (
      <div className="focus-body">
        <FocusSidebar />
        <Stage />
      </div>
    ) : (
      <div className={workspaceDocked ? 'standard has-workspace-sidebar' : 'standard'}>
        {workspaceDocked ? <WorkspacePopover docked /> : null}
        <ChatPage />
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
        {treeUi.projectId && treeProject ? <NodeTreeWorkspace compact={false} /> : null}
        <WorkspacePopover />
        <WorkspaceCenter />
        <CapabilitiesPopover />
        <CapabilitiesCenter />
        <WallpaperPopover />
        <WallpaperWorkshop />
        <BrandMenuPopover />
        <TasksPopover />
        <TasksCenter />
        <DesignTreeStage />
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
