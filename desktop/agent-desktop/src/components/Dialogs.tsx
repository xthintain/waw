import { useState } from 'react'
import { tuiUpsertProject } from '../agent/tui-bridge'
import { emptySession, makeProject } from '../fixtures'
import { ModelPickerDialog } from '../main/ModelPicker'
import { setLastBrowseDir } from '../shell/pick-directory'
import { useDesktop } from '../store'
import { FolderBrowser } from './FolderBrowser'
import { HitlDialog } from './HitlDialog'
import { Settings } from './Settings'

export function Dialogs() {
  const { state, dispatch } = useDesktop()
  const wide = state.dialog === 'settings'
  const modelWide = state.dialog === 'model'

  return (
    <>
      <HitlDialog />
      {state.dialog ? (
        <div
          className="modal-back"
          role="presentation"
          onMouseDown={() => dispatch({ type: 'dialog', dialog: null })}
        >
          <div
            className={wide ? 'settings-wrap' : modelWide ? 'modal model-modal' : 'modal'}
            role="dialog"
            aria-modal="true"
            aria-labelledby="desk-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            {state.dialog === 'settings' ? <Settings /> : null}
            {state.dialog === 'open' ? <OpenDialog /> : null}
            {state.dialog === 'create' ? <CreateDialog /> : null}
            {state.dialog === 'remote' ? <RemoteDialog /> : null}
            {state.dialog === 'model' ? <ModelPickerDialog /> : null}
          </div>
        </div>
      ) : null}
    </>
  )
}

function OpenDialog() {
  const { state, dispatch } = useDesktop()
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [browsing, setBrowsing] = useState(false)

  if (browsing) {
    return (
      <FolderBrowser
        initialPath={path}
        onCancel={() => setBrowsing(false)}
        onSelect={(selected) => {
          setPath(selected)
          setBrowsing(false)
          setError('')
        }}
      />
    )
  }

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
        <div className="path-field">
          <input
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder="/home/me/app"
          />
          <button
            type="button"
            className="btn ghost browse-btn"
            onClick={() => {
              setError('')
              setBrowsing(true)
            }}
          >
            浏览
          </button>
        </div>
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
            setLastBrowseDir(location)
            const project = makeProject({ name, kind: 'local', location })
            void tuiUpsertProject(project)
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
            const project = makeProject({
              name: trimmed,
              kind: 'local',
              location: `~/projects/${trimmed}`,
            })
            void tuiUpsertProject(project)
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
            const project = makeProject({
              name: trimmedName,
              kind: 'remote',
              location,
            })
            void tuiUpsertProject(project)
            dispatch({ type: 'add-project', project, session: emptySession(project.id) })
          }}
        >
          连接
        </button>
      </div>
    </>
  )
}
