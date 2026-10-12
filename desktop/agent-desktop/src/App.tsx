import { Dialogs } from './components/Dialogs'
import { ChatPage } from './main/ChatPage'
import { Stage } from './main/Stage'
import { FocusSidebar } from './sidebar/FocusSidebar'
import { StandardSidebar } from './sidebar/StandardSidebar'
import { useDesktop } from './store'

export function App() {
  const { state } = useDesktop()
  if (state.mode === 'focus') {
    return (
      <div className="desk">
        <div className="focus-body">
          <FocusSidebar />
          <Stage />
        </div>
        <Dialogs />
      </div>
    )
  }
  return (
    <div className="desk">
      <div className="standard">
        <StandardSidebar />
        <ChatPage />
      </div>
      <Dialogs />
    </div>
  )
}
