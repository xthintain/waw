import { useEffect } from 'react'
import { CommandPalette } from './command/CommandPalette'
import { Dialogs } from './components/Dialogs'
import { ChatPage } from './main/ChatPage'
import { Stage } from './main/Stage'
import { startAppearanceSync } from './settings/apply-appearance'
import { TitleBar } from './shell/TitleBar'
import { FocusSidebar } from './sidebar/FocusSidebar'
import { PluginOverlays } from './sidebar/PluginSlot'
import { StandardSidebar } from './sidebar/StandardSidebar'
import { useDesktop } from './store'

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
    <div className="desk">
      <TitleBar />
      <div className="desk-body">{body}</div>
      <Dialogs />
      <PluginOverlays />
      <CommandPalette />
    </div>
  )
}
