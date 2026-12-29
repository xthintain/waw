import { useState } from 'react'
import { bootstrapProject } from '../agent/tree-bootstrap'
import { closePopover } from '../agent/holographic-ui-store'
import { tuiUpsertProject } from '../agent/tui-host-api'
import { emptySession, makeProject } from '../fixtures'
import { fsPathName, isAbsoluteFsPath } from '../lib/fs-path'
import { ModelPickerDialog } from '../main/ModelPicker'
import { setLastBrowseDir } from '../shell/pick-directory'
import { setProjectExpanded } from '../sidebar/prefs'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import { FolderBrowser } from './FolderBrowser'
import { HelpPanel } from './HelpPanel'
import { HitlDialog } from './HitlDialog'
import { RemoteProjectDialog } from './RemoteProjectDialog'
import { RequestDialog } from './RequestDialog'
import { RestoreDialog } from './RestoreDialog'
import { Settings } from './Settings'
import { SnapshotDialog } from './SnapshotDialog'
import { TreeProjectDialog } from './TreeProjectDialog'

export function Dialogs() {
  const { state, dispatch } = useDesktop()
  const wide = state.dialog === 'settings'
  const modelWide = state.dialog === 'model'
  const remoteWide = state.dialog === 'remote'
  const helpWide = state.dialog === 'help'

  return (
    <UiSlot id="dialogs">
      <>
        <UiSlot id="dialog.hitl">
          <HitlDialog />
        </UiSlot>
        {state.dialog ? (
          <div
            className="modal-back"
            role="presentation"
            onMouseDown={() => dispatch({ type: 'dialog', dialog: null })}
          >
            <div
              className={
                wide
                  ? 'settings-wrap'
                  : modelWide || remoteWide
                    ? 'modal model-modal remote-modal'
                    : helpWide
                      ? 'modal help-modal'
                      : 'modal'
              }
              role="dialog"
              aria-modal="true"
              aria-labelledby="desk-dialog-title"
              onMouseDown={(event) => event.stopPropagation()}
            >
              {state.dialog === 'settings' ? <Settings /> : null}
              {state.dialog === 'open' ? (
                <UiSlot id="dialog.open">
                  <OpenDialog />
                </UiSlot>
              ) : null}
              {state.dialog === 'create' ? (
                <UiSlot id="dialog.create">
                  <CreateDialog />
                </UiSlot>
              ) : null}
              {state.dialog === 'tree' ? (
                <UiSlot id="dialog.tree">
                  <TreeProjectDialog />
                </UiSlot>
              ) : null}
              {state.dialog === 'model' ? (
                <UiSlot id="dialog.model">
                  <ModelPickerDialog />
                </UiSlot>
              ) : null}
              {state.dialog === 'remote' ? (
                <UiSlot id="dialog.remote">
                  <RemoteProjectDialog />
                </UiSlot>
              ) : null}
              {state.dialog === 'snapshot' ? (
                <UiSlot id="dialog.snapshot">
                  <SnapshotDialog />
                </UiSlot>
              ) : null}
              {state.dialog === 'help' ? (
                <UiSlot id="dialog.help">
                  <HelpPanel />
                </UiSlot>
              ) : null}
              {state.dialog === 'restore' ? (
                <UiSlot id="dialog.restore">
                  <RestoreDialog />
                </UiSlot>
              ) : null}
            </div>
          </div>
        ) : null}
        <RequestDialog />
      </>
    </UiSlot>
  )
}

function OpenDialog() {
  const { state, dispatch } = useDesktop()
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [browsing, setBrowsing] = useState(false)

  if (browsing) {
    return (
      <UiSlot id="dialog.folder-browser">
        <FolderBrowser
          initialPath={path}
          onCancel={() => setBrowsing(false)}
          onSelect={(selected) => {
            setPath(selected)
            setBrowsing(false)
            setError('')
          }}
        />
      </UiSlot>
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
              onClick={() => {
                dispatch({ type: 'select-project', id: project.id })
                // Show the timeline under the project row.
                setProjectExpanded(project.id, true)
                closePopover()
                // A tree project re-checks on open; a plain local project is
                // refused by the policy's kind gate and stays plain.
                void bootstrapProject(project, 'open')
              }}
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
            placeholder={'/home/me/app 或 D:\\work\\app'}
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
            // Absolute on either platform: `/…`, `C:\…`, `C:/…`, `\\server\share`.
            if (!isAbsoluteFsPath(location)) {
              setError('用绝对路径')
              return
            }
            const name = fsPathName(location)
            setLastBrowseDir(location)
            const project = makeProject({ name, kind: 'local', location })
            void tuiUpsertProject(project)
            dispatch({ type: 'add-project', project, session: emptySession(project.id) })
            // The new conversation lands under the project row; keep it open.
            // No bootstrap here: this entry creates a plain local project.
            setProjectExpanded(project.id, true)
            closePopover()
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
  const [path, setPath] = useState('')
  const [error, setError] = useState('')

  return (
    <>
      <h2 id="desk-dialog-title">创建项目</h2>
      <label>
        路径
        <input
          value={path}
          onChange={(event) => setPath(event.target.value)}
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
            // A project is named, not pathed: the value is relative to
            // ~/projects and the host creates the folder when a turn binds it.
            const rel = path
              .trim()
              .replace(/^\.\/+/, '')
              .replace(/\/+$/, '')
            const segments = rel.split('/')
            if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
              setError('写相对路径；绝对路径请用「打开」')
              return
            }
            if (
              segments.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))
            ) {
              setError('路径里不能有空段、.. 或反斜杠')
              return
            }
            const project = makeProject({
              name: segments[segments.length - 1]!,
              kind: 'local',
              location: `~/projects/${rel}`,
            })
            void tuiUpsertProject(project)
            dispatch({ type: 'add-project', project, session: emptySession(project.id) })
            setProjectExpanded(project.id, true)
            closePopover()
          }}
        >
          创建
        </button>
      </div>
    </>
  )
}
