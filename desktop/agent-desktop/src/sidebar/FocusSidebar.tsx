import { Composer } from '../main/Composer'
import { TaskStrip } from '../main/TaskStrip'
import { FocusHints } from './FocusHints'
import { FocusLog } from './FocusLog'
import { FocusSlot } from './FocusSlot'
import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { sessionOwnsRun, useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'

export function FocusSidebar() {
  const { state, session } = useDesktop()
  const title = session.title || '新对话'
  const running = sessionOwnsRun(state, session.id)
  return (
    <UiSlot id="focus.sidebar">
      <section className="focus-chat" aria-label="聊天">
        <UiSlot id="focus.aurora">
          <div className="focus-aurora" aria-hidden="true">
            <span className="aurora-a" />
            <span className="aurora-b" />
            <span className="aurora-c" />
          </div>
        </UiSlot>

        <UiSlot id="focus.head">
          <header className="focus-head">
            <div className="focus-mark">
              <UiSlot id="focus.mark">
                <Mark />
              </UiSlot>
            </div>
            <div className="focus-head-copy">
              <div className="focus-meta">
                <span className="focus-mode-label">专注</span>
                <span
                  className={`focus-live${running ? ' is-running' : ''}`}
                  aria-label={running ? '运行中' : '空闲'}
                  role="status"
                />
              </div>
              <UiSlot id="focus.title">
                <h1 className="focus-title" title={title}>
                  {title}
                </h1>
              </UiSlot>
            </div>
          </header>
        </UiSlot>

        <UiSlot id="focus.log">
          <FocusLog />
        </UiSlot>
        <UiSlot id="focus.slot">
          <FocusSlot />
        </UiSlot>
        <UiSlot id="focus.tasks">
          <TaskStrip compact />
        </UiSlot>
        <UiSlot id="focus.composer">
          <Composer />
        </UiSlot>
        <UiSlot id="focus.hints">
          <FocusHints />
        </UiSlot>
        <UiSlot id="focus.mode-dock">
          <ModeDock />
        </UiSlot>
      </section>
    </UiSlot>
  )
}
