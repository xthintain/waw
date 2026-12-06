/**
 * Focus mode's right half: panes the host can actually fill — the project
 * overview (resting home), the latest apply-patch call's patch, the
 * conversation's tool calls, and the task panel (the same content the
 * standard-mode dock shows) — plus any stage tab a plugin contributes (the
 * built-in browser is one).
 *
 * The overview and console tabs are always available (one is the resting
 * page, the other a record), so the stage has something to show from the first
 * second; diff lights up once a patch exists. Plugin tabs are always available
 * and never auto-focus.
 */
import { useSyncExternalStore } from 'react'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import { PluginRender } from '../plugin/PluginRender'
import { getPluginSurfaces, getPlugins, subscribePlugins } from '../plugin/registry'
import { isPluginSurface, type BuiltinSurface, type Surface } from '../types'
import { ScheduledTasks } from './ScheduledTasks'
import { TasksPanel } from './TasksPanel'
import { ConsoleSurface } from './surfaces/ConsoleSurface'
import { DiffSurface } from './surfaces/DiffSurface'
import { FocusOverviewSurface } from './surfaces/FocusOverviewSurface'
import { WallpaperOpacityControl } from './WallpaperOpacityControl'

const BUILTIN_TABS: { id: BuiltinSurface; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'diff', label: '代码更改' },
  { id: 'console', label: '控制台' },
  { id: 'tasks', label: '任务' },
]

export function Stage() {
  const { session, dispatch } = useDesktop()
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  const surfaces = getPluginSurfaces(plugins)
  const tabs: { id: Surface; label: string }[] = [
    ...BUILTIN_TABS,
    ...surfaces.map((surface) => ({ id: surface.id as Surface, label: surface.label })),
  ]
  // A stored tab can outlive the plugin that owned it; fall back to the
  // resting overview page rather than rendering an empty stage.
  const stored = session.activeSurface
  const active: Surface = stored && tabs.some((tab) => tab.id === stored) ? stored : 'overview'
  const pluginSurface = isPluginSurface(active)
    ? (surfaces.find((surface) => surface.id === active) ?? null)
    : null
  // Overview, console, and tasks are always available; diff lights up with a
  // patch; plugin surfaces own their own content.
  const ready = (surface: Surface): boolean => {
    if (surface === 'overview' || surface === 'console' || surface === 'tasks') return true
    if (surface === 'diff') return session.readySurfaces.includes('diff')
    return surfaces.some((item) => item.id === surface)
  }

  return (
    <UiSlot id="stage">
      <section className="stage" aria-label="主画面">
        <WallpaperOpacityControl placement="stage" />
        <UiSlot id="stage.tabs">
          <div className="tabs" role="tablist">
            {tabs.map((tab) => {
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
            {pluginSurface ? (
              <PluginRender key={pluginSurface.id} component={pluginSurface.component} />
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
