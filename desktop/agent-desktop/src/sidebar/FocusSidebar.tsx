import { Composer } from '../main/Composer'
import { FocusHints } from './FocusHints'
import { FocusLog } from './FocusLog'
import { FocusSlot } from './FocusSlot'
import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { useDesktop } from '../store'

export function FocusSidebar() {
  const { state, session } = useDesktop()
  const title = session.title || '新对话'
  return (
    <section className="focus-chat" aria-label="聊天">
      <div className="focus-aurora" aria-hidden="true">
        <span className="aurora-a" />
        <span className="aurora-b" />
        <span className="aurora-c" />
      </div>

      <header className="focus-head">
        <div className="focus-mark">
          <Mark />
        </div>
        <div className="focus-head-copy">
          <div className="focus-meta">
            <span className="focus-mode-label">专注</span>
            <span
              className={`focus-live${state.running ? ' is-running' : ''}`}
              aria-label={state.running ? '运行中' : '空闲'}
              role="status"
            />
          </div>
          <h1 className="focus-title" title={title}>
            {title}
          </h1>
        </div>
      </header>

      <FocusLog />
      <FocusSlot />
      <Composer />
      <FocusHints />
      <ModeDock />
    </section>
  )
}
