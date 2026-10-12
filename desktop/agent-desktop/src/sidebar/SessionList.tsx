import { useDesktop } from '../store'
import { RemoteIcon } from './RemoteIcon'

export function SessionList() {
  const { state, dispatch } = useDesktop()
  return (
    <div className="session-list">
      {state.projects.map((project) => {
        const sessions = state.sessions.filter((session) => session.projectId === project.id)
        return (
          <div key={project.id}>
            <div className="group">
              {project.name}
              {project.kind === 'remote' ? (
                <span className="remote" title="远程">
                  <RemoteIcon />
                  <i className="live" />
                </span>
              ) : null}
            </div>
            {sessions.map((session) => (
              <button
                key={session.id}
                type="button"
                className={session.id === state.activeSessionId ? 'row on' : 'row'}
                onClick={() => dispatch({ type: 'select-session', id: session.id })}
              >
                {session.title}
                <span className="sub">{session.when}</span>
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}
