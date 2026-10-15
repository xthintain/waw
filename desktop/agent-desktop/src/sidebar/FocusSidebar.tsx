import { Composer } from '../main/Composer'
import { FocusHints } from './FocusHints'
import { FocusLog } from './FocusLog'
import { FocusSlot } from './FocusSlot'
import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { useDesktop } from '../store'

export function FocusSidebar() {
  const { session } = useDesktop()
  return (
    <section className="focus-chat" aria-label="聊天">
      <div className="pane">
        <Mark />
        <span>{session.title}</span>
      </div>
      <FocusLog />
      <FocusSlot />
      <Composer />
      <FocusHints />
      <ModeDock />
    </section>
  )
}
