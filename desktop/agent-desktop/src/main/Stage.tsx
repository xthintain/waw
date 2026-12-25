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
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  closeScrimChat,
  getHolographicUi,
  getHolographicUiVersion,
  openScrimChat,
  openWorkshop,
  setStageAvailable,
  subscribeHolographicUi,
  toggleScrimChat,
} from '../agent/holographic-ui-store'
import { Icon } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { sessionOwnsRun, useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import { PluginRender } from '../plugin/PluginRender'
import { getPluginSurfaces, getPlugins, subscribePlugins } from '../plugin/registry'
import {
  isPluginSurface,
  type BuiltinSurface,
  type RunTrailStep,
  type Session,
  type Surface,
} from '../types'
import { ChatPage } from './ChatPage'
import { ScheduledTasks } from './ScheduledTasks'
import { TasksPanel } from './TasksPanel'
import { ConsoleSurface } from './surfaces/ConsoleSurface'
import { DiffSurface } from './surfaces/DiffSurface'
import { FocusOverviewSurface } from './surfaces/FocusOverviewSurface'

const BUILTIN_TABS: { id: BuiltinSurface; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'diff', label: '代码更改' },
  { id: 'console', label: '控制台' },
  { id: 'tasks', label: '任务' },
]

type StageDescription = {
  key: string
  text: string
  running: boolean
}

function resolveStageDescription(
  session: Session,
  trail: RunTrailStep[],
  running: boolean,
): StageDescription | null {
  const slotText = session.slot?.description?.trim()
  if (slotText) {
    return {
      key: `${session.slot!.key}:${slotText}`,
      text: slotText,
      running: session.slot!.running || running,
    }
  }
  for (let i = session.messages.length - 1; i >= 0; i -= 1) {
    const tools = session.messages[i]?.tools ?? []
    for (let j = tools.length - 1; j >= 0; j -= 1) {
      const tool = tools[j]
      const desc = tool?.description?.trim()
      if (tool?.status === 'running' && desc) {
        return { key: `${tool.id}:${desc}`, text: desc, running: true }
      }
    }
  }
  if (running && trail.length > 0) {
    const latest = trail[trail.length - 1]
    const label = latest?.label?.trim()
    if (label) {
      return { key: `${latest.id}:${label}`, text: label, running: !latest.endedAt }
    }
  }
  return null
}

export function Stage() {
  const { state, session, dispatch, setMode } = useDesktop()
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const hui = getHolographicUi()
  const running = sessionOwnsRun(state, session.id)
  const scrimOpen = state.mode === 'focus' && hui.scrimOpen
  const trail = state.runTrailBySession[session.id] ?? []

  useEffect(() => {
    setStageAvailable(true)
  }, [])

  // Post-operation auto-freeze: when the active session finishes a run while
  // in holographic fullscreen stage, freeze the stage behind the dark scrim
  // and open the centered normal ChatPage.
  const prevRunRef = useRef<{ sessionId: string; running: boolean }>({
    sessionId: session.id,
    running,
  })
  useEffect(() => {
    const prev = prevRunRef.current
    prevRunRef.current = { sessionId: session.id, running }
    if (state.mode === 'focus' && prev.sessionId === session.id && prev.running && !running) {
      openScrimChat(true)
    }
  }, [state.mode, session.id, running])

  useEffect(() => {
    if (!scrimOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (state.dialog !== null || state.palette) return
      const current = getHolographicUi()
      if (current.activePopover !== null || current.activeWorkshop !== null) return
      event.preventDefault()
      closeScrimChat()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [scrimOpen, state.dialog, state.palette])

  const stageDesc = useMemo(
    () => resolveStageDescription(session, trail, running),
    [session, trail, running],
  )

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
      <section
        className={`stage${scrimOpen ? ' stage-frozen' : ''}`}
        data-frozen={scrimOpen ? '1' : undefined}
        aria-label="主画面"
      >
        <div className="stage-head">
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
          <div className="stage-head-center" aria-live="polite">
            {stageDesc ? (
              <span
                key={stageDesc.key}
                className={`stage-description${stageDesc.running ? ' is-running' : ''}`}
                title={stageDesc.text}
              >
                {stageDesc.text}
              </span>
            ) : null}
          </div>
          <div className="stage-head-actions">
            <Tip label="打开工作流中心">
              <button
                type="button"
                className="stage-icon-btn"
                aria-label="打开工作流中心"
                onClick={() => openWorkshop('capabilities', { capabilitiesTab: 'workflows' })}
              >
                <Icon name="tasks" size={14} />
              </button>
            </Tip>
            <Tip label={scrimOpen ? '收起聊天浮层 · Alt+Space' : '展开聊天浮层 · Alt+Space'}>
              <button
                type="button"
                className={`stage-icon-btn${scrimOpen ? ' is-active' : ''}`}
                aria-label={scrimOpen ? '收起聊天浮层' : '展开聊天浮层'}
                aria-pressed={scrimOpen}
                onClick={() => toggleScrimChat()}
              >
                <Icon name="chat" size={14} />
              </button>
            </Tip>
            <Tip label="切换至动作流聊天页">
              <button
                type="button"
                className="stage-icon-btn"
                aria-label="切换至动作流聊天页"
                onClick={() => {
                  setStageAvailable(true)
                  closeScrimChat()
                  setMode('standard')
                }}
              >
                <Icon name="panes" size={14} />
              </button>
            </Tip>
          </div>
        </div>
        <UiSlot id="stage.surface">
          <div className="stage-surface" aria-hidden={scrimOpen ? 'true' : undefined}>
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
        {scrimOpen ? (
          <div
            className="holographic-scrim"
            role="presentation"
            data-testid="holographic-scrim"
            data-auto-frozen={hui.scrimAutoFrozen ? '1' : undefined}
            onClick={() => closeScrimChat()}
          >
            <div
              className="holographic-scrim-chat"
              role="dialog"
              aria-modal="true"
              aria-label="全息聊天浮层"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="holographic-scrim-close"
                aria-label="关闭聊天浮层并返回全屏界面"
                title="关闭并返回全屏界面 · Alt+Space / Esc"
                onClick={() => closeScrimChat()}
              >
                <Icon name="close" size={14} />
              </button>
              <ChatPage inScrim />
            </div>
          </div>
        ) : null}
      </section>
    </UiSlot>
  )
}
