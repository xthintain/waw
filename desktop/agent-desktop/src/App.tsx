import { useEffect } from 'react'
import { CommandPalette } from './command/CommandPalette'
import { BackgroundTaskPanel } from './components/BackgroundTaskPanel'
import { Dialogs } from './components/Dialogs'
import { ParallelPanel } from './overlays/ParallelPanel'
import { ChatPage } from './main/ChatPage'
import { Stage } from './main/Stage'
import { startAppearanceSync } from './settings/apply-appearance'
import { TitleBar } from './shell/TitleBar'
import { FocusSidebar } from './sidebar/FocusSidebar'
import { PluginOverlays } from './sidebar/PluginSlot'
import { StandardSidebar } from './sidebar/StandardSidebar'
import { useDesktop } from './store'
import { UiSlot } from './plugin/UiSlot'

export function App() {
  const { state } = useDesktop()
  useEffect(() => startAppearanceSync(), [])
  const body =
    state.mode === 'focus' ? (
      <div className="focus-body">
        <FocusSidebar />
        <Stage />
      </div>
    ) : (
      <div className="standard">
        <StandardSidebar />
        <ChatPage />
      </div>
    )

  return (
    <UiSlot id="app">
      <div className="desk">
        <TitleBar />
        <UiSlot id="app.body">
          <div className="desk-body">{body}</div>
        </UiSlot>
        <Dialogs />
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
