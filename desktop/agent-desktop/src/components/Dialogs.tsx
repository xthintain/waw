import { useState } from 'react'
import { emptySession } from '../fixtures'
import { useDesktop } from '../store'

export function Dialogs() {
  const { state, dispatch } = useDesktop()
  if (!state.dialog) return null

  return (
    <div
      className="modal-back"
      role="presentation"
      onMouseDown={() => dispatch({ type: 'dialog', dialog: null })}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="desk-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {state.dialog === 'open' ? <OpenDialog /> : null}
        {state.dialog === 'create' ? <CreateDialog /> : null}
        {state.dialog === 'remote' ? <RemoteDialog /> : null}
      </div>
    </div>
  )
}

function OpenDialog() {
  const { state, dispatch } = useDesktop()
  const [path, setPath] = useState('')
  const [error, setError] = useState('')

  return (
    <>
      <h2 id="desk-dialog-title">打开</h2>
      <ul className="project-list">
        {state.projects.map((project) => (
          <li key={project.id}>
            <button
              type="button"
              onClick={() => dispatch({ type: 'select-project', id: project.id })}
            >
              <strong>{project.name}</strong>
              <span>{project.location}</span>
            </button>
          </li>
        ))}
      </ul>
      <label>
        目录
        <input
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder="/home/me/app"
        />
      </label>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn ghost"
          onClick={() => dispatch({ type: 'dialog', dialog: null })}
        >
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          onClick={() => {
            const location = path.trim()
            if (!location.startsWith('/')) {
              setError('用绝对路径')
              return
            }
            const name = location.split('/').filter(Boolean).at(-1) ?? 'project'
            const project = { id: crypto.randomUUID(), name, kind: 'local' as const, location }
            dispatch({ type: 'add-project', project, session: emptySession(project.id) })
          }}
        >
          打开目录
        </button>
      </div>
    </>
  )
}

function CreateDialog() {
  const { dispatch } = useDesktop()
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  return (
    <>
      <h2 id="desk-dialog-title">创建项目</h2>
      <label>
        名称
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="my-app"
        />
      </label>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn ghost"
          onClick={() => dispatch({ type: 'dialog', dialog: null })}
        >
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          onClick={() => {
            const trimmed = name.trim()
            if (!trimmed || /[\\/]|\.\./.test(trimmed)) {
              setError('只写一层目录名')
              return
            }
            const project = {
              id: crypto.randomUUID(),
              name: trimmed,
              kind: 'local' as const,
              location: `~/projects/${trimmed}`,
            }
            dispatch({ type: 'add-project', project, session: emptySession(project.id) })
          }}
        >
          创建
        </button>
      </div>
    </>
  )
}

function RemoteDialog() {
  const { dispatch } = useDesktop()
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [error, setError] = useState('')

  return (
    <>
      <h2 id="desk-dialog-title">远程</h2>
      <label>
        名称
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="edge-worker"
        />
      </label>
      <label>
        地址
        <input
          value={host}
          onChange={(event) => setHost(event.target.value)}
          placeholder="ssh://host/path"
        />
      </label>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn ghost"
          onClick={() => dispatch({ type: 'dialog', dialog: null })}
        >
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          onClick={() => {
            const trimmedName = name.trim()
            const location = host.trim()
            if (!trimmedName || !location) {
              setError('名称和地址都要填')
              return
            }
            const project = {
              id: crypto.randomUUID(),
              name: trimmedName,
              kind: 'remote' as const,
              location,
            }
            dispatch({ type: 'add-project', project, session: emptySession(project.id) })
          }}
        >
          连接
        </button>
      </div>
    </>
  )
}
