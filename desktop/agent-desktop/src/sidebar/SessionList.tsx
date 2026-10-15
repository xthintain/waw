import { useSyncExternalStore } from 'react'
import {
  isTuiHostConnected,
  tuiNewSession,
  tuiPatchSessionMeta,
  tuiUpsertProject,
} from '../agent/tui-bridge'
import { emptySession } from '../fixtures'
import { useDesktop } from '../store'
import { sortProjects, sortSessions } from './arrange'
import { ItemActions } from './ItemActions'
import { getSidebarPrefs, subscribeSidebarPrefs } from './prefs'
import { RemoteIcon } from './RemoteIcon'
import { SidebarArrange } from './SidebarArrange'

export function SessionList() {
  const { state, dispatch } = useDesktop()
  const prefs = useSyncExternalStore(subscribeSidebarPrefs, getSidebarPrefs, getSidebarPrefs)
  const projects = sortProjects(state.projects, state.sessions, prefs.arrange, prefs.showArchived)

  const newChatInProject = (projectId: string) => {
    if (!isTuiHostConnected()) {
      dispatch({ type: 'add-session', session: emptySession(projectId) })
      return
    }
    void tuiNewSession().then((created) => {
      const id = created.id
      if (id) void tuiPatchSessionMeta(id, { projectId, title: '新会话' })
      dispatch({
        type: 'add-session',
        session: emptySession(projectId, '新会话', id),
      })
    })
  }

  return (
    <div className="session-list">
      <SidebarArrange />
      {projects.map((project) => {
        const sessions = sortSessions(
          state.sessions.filter((session) => session.projectId === project.id),
          prefs.arrange,
          prefs.showArchived,
        )
        return (
          <div
            key={project.id}
            className={project.archived ? 'project-block archived' : 'project-block'}
          >
            <div className="group">
              <span className="group-name">
                {project.pinned ? <span className="pin-dot" title="已置顶" /> : null}
                {project.name}
                {project.archived ? <span className="tag">已归档</span> : null}
              </span>
              {project.kind === 'remote' ? (
                <span className="remote" title="远程">
                  <RemoteIcon />
                  <i className="live" />
                </span>
              ) : null}
              <ItemActions
                pinned={project.pinned}
                archived={project.archived}
                onNewChat={() => newChatInProject(project.id)}
                onPin={() => {
                  dispatch({ type: 'toggle-project-pin', id: project.id })
                  void tuiUpsertProject({
                    ...project,
                    pinned: !project.pinned,
                  })
                }}
                onArchive={() => {
                  dispatch({ type: 'toggle-project-archive', id: project.id })
                  void tuiUpsertProject({
                    ...project,
                    archived: !project.archived,
                  })
                }}
                onDelete={() => dispatch({ type: 'delete-project', id: project.id })}
              />
            </div>
            {sessions.map((session) => (
              <div
                key={session.id}
                className={
                  session.id === state.activeSessionId
                    ? session.archived
                      ? 'row on archived'
                      : 'row on'
                    : session.archived
                      ? 'row archived'
                      : 'row'
                }
              >
                <button
                  type="button"
                  className="row-main"
                  onClick={() => dispatch({ type: 'select-session', id: session.id })}
                >
                  <span className="row-title">
                    {session.pinned ? <span className="pin-dot" title="已置顶" /> : null}
                    <span className="row-title-text">{session.title}</span>
                    {session.archived ? <span className="tag">已归档</span> : null}
                  </span>
                  <span className="sub">{session.when}</span>
                </button>
                <ItemActions
                  pinned={session.pinned}
                  archived={session.archived}
                  onPin={() => {
                    dispatch({ type: 'toggle-session-pin', id: session.id })
                    void tuiPatchSessionMeta(session.id, { pinned: !session.pinned })
                  }}
                  onArchive={() => {
                    dispatch({ type: 'toggle-session-archive', id: session.id })
                    void tuiPatchSessionMeta(session.id, { archived: !session.archived })
                  }}
                  onDelete={() => dispatch({ type: 'delete-session', id: session.id })}
                />
              </div>
            ))}
            {sessions.length === 0 ? <p className="empty-hint">暂无会话</p> : null}
          </div>
        )
      })}
      {projects.length === 0 ? <p className="empty-hint">暂无项目</p> : null}
    </div>
  )
}
