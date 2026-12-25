import { useSyncExternalStore } from 'react'
import {
  getHolographicUi,
  getHolographicUiVersion,
  setFocusHudOpen,
  subscribeHolographicUi,
} from '../agent/holographic-ui-store'
import { Icon } from '../components/ui/Icon'
import { Composer } from '../main/Composer'
import { TaskStrip } from '../main/TaskStrip'
import { FocusHints } from './FocusHints'
import { FocusLog } from './FocusLog'
import { FocusSlot } from './FocusSlot'
import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { FocusStatus } from './FocusStatus'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'

export function FocusSidebar() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const hudOpen = getHolographicUi().focusHudOpen
  const title = session.title || '新对话'
  return (
    <UiSlot id="focus.sidebar">
      <section
        className={`focus-chat${hudOpen ? ' is-hud-open' : ' is-collapsed'}`}
        aria-label="聊天"
        aria-hidden={hudOpen ? undefined : 'true'}
        data-hud-open={hudOpen ? '1' : '0'}
      >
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
                <FocusStatus />
              </div>
              <UiSlot id="focus.title">
                <h1 className="focus-title" title={title}>
                  {title}
                </h1>
              </UiSlot>
            </div>
            {hudOpen ? (
              <button
                type="button"
                className="focus-hud-close"
                aria-label="收起侧边 HUD"
                title="收起侧边 HUD"
                onClick={() => setFocusHudOpen(false)}
              >
                <Icon name="close" size={13} />
              </button>
            ) : null}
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
