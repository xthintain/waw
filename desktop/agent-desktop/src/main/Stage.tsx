/**
 * Focus mode's right half: two panes the host can actually fill — the latest
 * apply-patch call's patch, and the conversation's tool calls.
 *
 * The console tab is always available (it is a record, not a preview), so the
 * stage has something to show from the first second; diff lights up once a
 * patch exists.
 */
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import type { Surface } from '../types'
import { ConsoleSurface } from './surfaces/ConsoleSurface'
import { DiffSurface } from './surfaces/DiffSurface'

const TABS: { id: Surface; label: string }[] = [
  { id: 'diff', label: '代码更改' },
  { id: 'console', label: '控制台' },
]

export function Stage() {
  const { session, dispatch } = useDesktop()
  const active = session.activeSurface ?? 'console'
  const ready = (surface: Surface): boolean =>
    surface === 'console' || session.readySurfaces.includes(surface)

  return (
    <UiSlot id="stage">
      <section className="stage" aria-label="主画面">
        <UiSlot id="stage.tabs">
          <div className="tabs" role="tablist">
            {TABS.map((tab) => {
              const on = active === tab.id
              const className = on ? 'on' : ready(tab.id) ? undefined : 'off'
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  className={className}
                  aria-selected={on}
                  disabled={!ready(tab.id)}
                  onClick={() =>
                    dispatch({ type: 'active-surface', sessionId: session.id, surface: tab.id })
                  }
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
        </UiSlot>
        <UiSlot id="stage.surface">
          <div className="stage-surface">
            {active === 'diff' ? (
              <UiSlot id="stage.diff">
                <DiffSurface />
              </UiSlot>
            ) : null}
            {active === 'console' ? (
              <UiSlot id="stage.console">
                <ConsoleSurface />
              </UiSlot>
            ) : null}
          </div>
        </UiSlot>
      </section>
    </UiSlot>
  )
}
