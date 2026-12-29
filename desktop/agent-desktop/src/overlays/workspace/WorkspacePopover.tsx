/**
 * Level 1 contextual popover for workspaces, sessions, and remote agents.
 *
 * Replaces the permanently docked StandardSidebar while keeping every
 * `sidebar.*` `<UiSlot>` intact and mounted when the user opens the hub.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openWorkshop,
  setWorkspaceLayout,
  subscribeHolographicUi,
  toggleWorkspaceLayout,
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

export function WorkspacePopover({ docked = false }: { docked?: boolean }) {
  const { state, dispatch } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const ui = getHolographicUi()
  const isSidebar = ui.workspaceLayout === 'sidebar'
  const open = docked
    ? isSidebar && state.mode === 'standard'
    : ui.activePopover === 'workspace' && !(isSidebar && state.mode === 'standard')
  const [pendingRemoteId, setPendingRemoteId] = useState<string | null>(null)
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const pendingRemoteRef = useRef<string | null>(null)
  const pendingSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const openRef = useRef(open)
  const reqSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    openRef.current = open
    if (!open) {
      reqSeqRef.current += 1
      setRemoteError(null)
    }
    return () => {
      if (open) {
        openRef.current = false
      }
    }
  }, [open])

  if (!open) return null

  const remoteProjects = state.projects.filter((project) => project.kind === 'remote')

  const selectRemoteProject = (project: Project) => {
    if (pendingRemoteRef.current !== null) return
    setRemoteError(null)
    const existing = state.sessions.find(
      (session) => session.projectId === project.id && !session.archived,
    )
    if (existing) {
      dispatch({ type: 'select-session', id: existing.id })
      setProjectExpanded(project.id, true)
      closePopover()
      return
    }
    const modelId = getLlmHub().activeModelId
    if (!isTuiHostConnected()) {
      const local = emptySession(project.id, '新会话', undefined, modelId)
      setSessionModel(local.id, modelId)
      dispatch({ type: 'add-session', session: local })
      setProjectExpanded(project.id, true)
      closePopover()
      return
    }

    pendingRemoteRef.current = project.id
    setPendingRemoteId(project.id)
    const seq = ++reqSeqRef.current
    pendingSeqRef.current = seq
    let popoverLeft = false
    const unsubscribePopover = subscribeHolographicUi(() => {
      if (getHolographicUi().activePopover !== 'workspace') {
        popoverLeft = true
      }
    })
    const isCurrentAndOpen = () =>
      mountedRef.current &&
      openRef.current &&
      !popoverLeft &&
      getHolographicUi().activePopover === 'workspace' &&
      reqSeqRef.current === seq

    void (async () => {
      try {
        const created = await tuiNewSession({ projectId: project.id, title: '新会话' })
        if (!created.ok || !created.id) {
          if (isCurrentAndOpen()) {
            setRemoteError('创建远端会话失败，请确认 TUI host 连接正常')
          }
          return
        }
        const id = created.id
        void tuiPatchSessionMeta(id, { projectId: project.id, title: '新会话' })
        const local = emptySession(project.id, '新会话', id, modelId)
        setSessionModel(local.id, modelId)
        if (!isCurrentAndOpen()) {
          dispatch({ type: 'attach-session', session: local })
          return
        }
        dispatch({ type: 'add-session', session: local })
        setProjectExpanded(project.id, true)
        closePopover()
      } catch {
        if (isCurrentAndOpen()) {
          setRemoteError('创建远端会话失败，请确认 TUI host 连接正常')
        }
      } finally {
        unsubscribePopover()
        if (pendingSeqRef.current === seq) {
          pendingRemoteRef.current = null
          if (mountedRef.current) setPendingRemoteId(null)
        }
      }
    })()
  }

  const panel = (
    <UiSlot id="sidebar">
      <aside
        className={`nav workspace-popover-nav${docked ? ' is-docked' : ''}`}
        aria-label="工作区"
      >
        <div className="nav-head workspace-popover-head">
          <UiSlot id="sidebar.mark">
            <Mark />
          </UiSlot>
          <span className="workspace-popover-title">工作区</span>
          <div className="workspace-popover-head-actions">
            <Tip label={isSidebar ? '切回弹窗模式' : '固定为侧栏模式'}>
              <button
                type="button"
                role="switch"
                aria-checked={isSidebar}
                aria-label="侧栏模式"
                className={`workspace-mode-switch${isSidebar ? ' on' : ''}`}
                onClick={() => toggleWorkspaceLayout()}
              >
                <span className="workspace-mode-switch-label">侧栏</span>
                <span className="workspace-mode-switch-track" aria-hidden="true">
                  <span className="workspace-mode-switch-thumb" />
                </span>
              </button>
            </Tip>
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
            <Tip label={docked ? '收起侧栏' : '关闭 · Esc'}>
              <button
                type="button"
                className="workspace-icon-btn"
                aria-label={docked ? '收起侧栏' : '关闭工作区浮窗'}
                onClick={() => {
                  if (docked) setWorkspaceLayout('popover')
                  closePopover()
                }}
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
              disabled={pendingRemoteId !== null}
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
              if (!docked) closePopover()
              dispatch({ type: 'dialog', dialog: 'remote' })
            }}
          >
            + 远程主机
          </button>
        </div>
        {remoteError ? (
          <div className="workspace-remote-error" role="alert">
            <span>{remoteError}</span>
            <button
              type="button"
              className="workspace-remote-error-dismiss"
              aria-label="关闭错误提示"
              onClick={() => setRemoteError(null)}
            >
              ×
            </button>
          </div>
        ) : null}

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
  )

  if (docked) {
    return <div className="workspace-sidebar-dock">{panel}</div>
  }

  return (
    <div
      className="holo-popover-backdrop workspace-popover-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePopover()
      }}
    >
      <div className="workspace-popover" role="dialog" aria-modal="false" aria-label="工作区与会话">
        {panel}
      </div>
    </div>
  )
}
