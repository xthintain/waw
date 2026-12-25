/**
 * Level 1 contextual popover for workspaces, sessions, and remote agents.
 *
 * Replaces the permanently docked StandardSidebar while keeping every
 * `sidebar.*` `<UiSlot>` intact and mounted when the user opens the hub.
 */
import { useSyncExternalStore } from 'react'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openWorkshop,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { isTuiHostConnected, tuiNewSession, tuiPatchSessionMeta } from '../../agent/tui-host-api'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { emptySession } from '../../fixtures'
import { setSessionModel } from '../../llm/session-models'
import { getLlmHub } from '../../llm/store'
import { UiSlot } from '../../plugin/UiSlot'
import { Mark } from '../../sidebar/Mark'
import { ModeDock } from '../../sidebar/ModeDock'
import { PluginSlot } from '../../sidebar/PluginSlot'
import { setProjectExpanded } from '../../sidebar/prefs'
import { SessionList } from '../../sidebar/SessionList'
import { WorkspaceActions } from '../../sidebar/WorkspaceActions'
import { useDesktop } from '../../store'
import type { Project } from '../../types'

export function WorkspacePopover() {
  const { state, dispatch } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const open = getHolographicUi().activePopover === 'workspace'

  if (!open) return null

  const remoteProjects = state.projects.filter((project) => project.kind === 'remote')

  const selectRemoteProject = (project: Project) => {
    const existing = state.sessions.find((session) => session.projectId === project.id)
    if (existing) {
      dispatch({ type: 'select-project', id: project.id })
      setProjectExpanded(project.id, true)
      closePopover()
      return
    }
    const modelId = getLlmHub().activeModelId
    const fallbackLocal = () => {
      const local = emptySession(project.id, '新会话', undefined, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
      setProjectExpanded(project.id, true)
      closePopover()
    }
    if (!isTuiHostConnected()) {
      fallbackLocal()
      return
    }
    void tuiNewSession({ projectId: project.id, title: '新会话' })
      .then((created) => {
        const id = created.id
        if (id) void tuiPatchSessionMeta(id, { projectId: project.id, title: '新会话' })
        const local = emptySession(project.id, '新会话', id, modelId)
        setSessionModel(local.id, modelId)
        dispatch({ type: 'add-session', session: local })
        setProjectExpanded(project.id, true)
        closePopover()
      })
      .catch(() => fallbackLocal())
  }

  return (
    <div
      className="holo-popover-backdrop workspace-popover-backdrop"
      role="presentation"
      onMouseDown={() => closePopover()}
    >
      <div
        className="workspace-popover"
        role="dialog"
        aria-modal="false"
        aria-label="工作区与会话"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <UiSlot id="sidebar">
          <aside className="nav workspace-popover-nav" aria-label="工作区">
            <div className="nav-head workspace-popover-head">
              <UiSlot id="sidebar.mark">
                <Mark />
              </UiSlot>
              <span className="workspace-popover-title">工作区</span>
              <div className="workspace-popover-head-actions">
                <Tip label="全屏详情">
                  <button
                    type="button"
                    className="workspace-icon-btn"
                    aria-label="全屏详情"
                    onClick={() => openWorkshop('workspace')}
                  >
                    <span aria-hidden="true">⤢</span>
                  </button>
                </Tip>
                <Tip label="关闭 · Esc">
                  <button
                    type="button"
                    className="workspace-icon-btn"
                    aria-label="关闭工作区浮窗"
                    onClick={() => closePopover()}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </Tip>
              </div>
            </div>

            <div className="workspace-remote-pills" role="group" aria-label="远程节点">
              {remoteProjects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className="workspace-remote-pill"
                  title={project.location}
                  onClick={() => selectRemoteProject(project)}
                >
                  <Icon name="globe" size={11} />
                  <span>{project.name}</span>
                </button>
              ))}
              <button
                type="button"
                className="workspace-remote-pill add"
                onClick={() => {
                  closePopover()
                  dispatch({ type: 'dialog', dialog: 'remote' })
                }}
              >
                + 远程主机
              </button>
            </div>

            <UiSlot id="sidebar.plugin-slot">
              <PluginSlot />
            </UiSlot>
            <UiSlot id="sidebar.actions">
              <WorkspaceActions />
            </UiSlot>
            <div className="workspace-popover-sessions">
              <SessionList />
            </div>
            <UiSlot id="sidebar.mode-dock">
              <ModeDock />
            </UiSlot>
          </aside>
        </UiSlot>
      </div>
    </div>
  )
}
