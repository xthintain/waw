import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import type { Surface } from '../types'
import { BrowserSurface } from './surfaces/BrowserSurface'
import { ConsoleSurface } from './surfaces/ConsoleSurface'
import { DiffSurface } from './surfaces/DiffSurface'
import { ModelSurface } from './surfaces/ModelSurface'

const TABS: { id: Surface; label: string }[] = [
  { id: 'diff', label: '代码更改' },
  { id: 'browser', label: '浏览器' },
  { id: 'console', label: '控制台' },
  { id: 'model', label: '模型设计' },
]

export function Stage() {
  const { session, dispatch } = useDesktop()
  const active = session.activeSurface
  return (
    <UiSlot id="stage">
      <section className="stage" aria-label="主画面">
        <UiSlot id="stage.tabs">
          <div className="tabs" role="tablist">
            {TABS.map((tab) => {
              const ready = session.readySurfaces.includes(tab.id)
              const className = active === tab.id ? 'on' : ready ? undefined : 'off'
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  className={className}
                  aria-selected={active === tab.id}
                  disabled={!ready}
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
          {active === 'diff' ? (
            <UiSlot id="stage.diff">
              <DiffSurface />
            </UiSlot>
          ) : null}
          {active === 'browser' ? (
            <UiSlot id="stage.browser">
              <BrowserSurface />
            </UiSlot>
          ) : null}
          {active === 'console' ? (
            <UiSlot id="stage.console">
              <ConsoleSurface />
            </UiSlot>
          ) : null}
          {active === 'model' ? (
            <UiSlot id="stage.model">
              <ModelSurface />
            </UiSlot>
          ) : null}
        </UiSlot>
      </section>
    </UiSlot>
  )
}
