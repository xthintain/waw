/**
 * Focus mode's right half: panes the host can actually fill — the latest
 * apply-patch call's patch, the conversation's tool calls, and the task panel
 * (the same content the standard-mode dock shows).
 *
 * The console tab is always available (it is a record, not a preview), so the
 * stage has something to show from the first second; diff lights up once a
 * patch exists.
 */
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import type { Surface } from '../types'
import { ScheduledTasks } from './ScheduledTasks'
import { TasksPanel } from './TasksPanel'
import { ConsoleSurface } from './surfaces/ConsoleSurface'
import { DiffSurface } from './surfaces/DiffSurface'
import { FocusOverviewSurface } from './surfaces/FocusOverviewSurface'

const TABS: { id: Surface; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'diff', label: '代码更改' },
  { id: 'console', label: '控制台' },
  { id: 'tasks', label: '任务' },
]

export function Stage() {
  const { session, dispatch } = useDesktop()
  const active = session.activeSurface ?? 'overview'
  // Overview, console, and tasks are always available; diff lights up with a patch.
  const ready = (surface: Surface): boolean =>
    surface === 'overview' ||
    surface === 'console' ||
    surface === 'tasks' ||
    session.readySurfaces.includes(surface)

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
            {active === 'overview' ? (
              <UiSlot id="stage.overview">
                <FocusOverviewSurface />
              </UiSlot>
            ) : null}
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
            {active === 'tasks' ? (
              <UiSlot id="stage.tasks">
                <div className="stage-tasks" data-panel="tasks">
                  <TasksPanel />
                  <ScheduledTasks />
                </div>
              </UiSlot>
            ) : null}
          </div>
        </UiSlot>
      </section>
    </UiSlot>
  )
}
