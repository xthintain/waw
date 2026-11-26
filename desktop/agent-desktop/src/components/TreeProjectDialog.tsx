/**
 * Create a 工程树 project: a local working tree with `.bdynd/`, Git history and
 * netdisk snapshot sync.
 *
 * This is not the ordinary 创建项目 flow. `tree.init` may `git init`, import
 * years of history and install a post-commit hook, so the project is persisted
 * only after the host succeeds: a failed mount must not leave a sidebar entry
 * that looks usable. Netdisk login stays in Settings; before login snapshots
 * queue locally.
 */
import { useState } from 'react'
import { bootstrapProject } from '../agent/tree-bootstrap'
import {
  tuiDeleteProject,
  tuiSetWorkspace,
  tuiTreeInit,
  tuiUpsertProject,
} from '../agent/tui-host-api'
import { emptySession, makeProject } from '../fixtures'
import { setProjectExpanded } from '../sidebar/prefs'
import { isAbsoluteFsPath } from '../lib/fs-path'
import { looksLikeWindows } from '../lib/platform'
import { parseTreeProjectLocation } from '../lib/tree-project'
import { setLastBrowseDir } from '../shell/pick-directory'
import { useDesktop } from '../store'
import { FolderBrowser } from './FolderBrowser'

export function TreeProjectDialog() {
  const { dispatch } = useDesktop()
  // Drive and UNC paths only exist on Windows; the parser keeps its old
  // rejections everywhere else, and the example follows the same rule.
  const windows = looksLikeWindows(navigator.userAgent)
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [browsing, setBrowsing] = useState(false)

  if (browsing) {
    return (
      <FolderBrowser
        initialPath={isAbsoluteFsPath(path) ? path : undefined}
        onCancel={() => setBrowsing(false)}
        onSelect={(selected) => {
          setPath(selected)
          setLastBrowseDir(selected)
          setBrowsing(false)
          setError('')
        }}
      />
    )
  }

  async function create() {
    const parsed = parseTreeProjectLocation(path, { windows })
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    setBusy(true)
    setError('')
    try {
      // The host resolves the path (creating `~/projects/...` on demand),
      // refuses home/repo/root, then runs bdy-core's tree.init.
      const tree = await tuiTreeInit({ location: parsed.location })
      if (!tree.ok) throw new Error(tree.message ?? '工程树初始化失败')

      const project = makeProject({
        name: parsed.name,
        kind: 'tree',
        location: parsed.location,
      })
      const saved = await tuiUpsertProject(project)
      if (!saved.ok) throw new Error(saved.message ?? '无法保存项目')

      // Bind before adding the session: the timeline and the first message must
      // both resolve to the directory that was just initialised.
      const session = emptySession(project.id)
      const bound = await tuiSetWorkspace(session.id, parsed.location)
      if (!bound.ok) {
        await tuiDeleteProject(project.id)
        throw new Error(bound.message ?? '无法绑定工程树工作区')
      }

      dispatch({ type: 'add-project', project, session })
      setProjectExpanded(project.id, true)
      // `tree.init` mounted the tree; bootstrap adds the first snapshot (the
      // timeline is empty) and flips nothing — the project is already `tree`.
      void bootstrapProject(project, 'create')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <h2 id="desk-dialog-title">工程树项目</h2>
      <label>
        路径
        <div className="path-field">
          <input
            value={path}
            disabled={busy}
            onChange={(event) => setPath(event.target.value)}
            placeholder={
              windows
                ? 'eng/demo、C:\\repos\\demo 或 \\\\server\\share\\repo'
                : 'eng/demo 或 /home/me/repo'
            }
            autoFocus
          />
          <button
            type="button"
            className="btn ghost browse-btn"
            disabled={busy}
            onClick={() => {
              setError('')
              setBrowsing(true)
            }}
          >
            浏览
          </button>
        </div>
      </label>
      {busy ? (
        <p className="form-hint">初始化中…（导入 Git 历史可能需要几分钟，请不要关闭窗口）</p>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          onClick={() => dispatch({ type: 'dialog', dialog: null })}
        >
          取消
        </button>
        <button type="button" className="btn solid" disabled={busy} onClick={() => void create()}>
          {busy ? '初始化中…' : '创建工程树项目'}
        </button>
      </div>
    </>
  )
}
