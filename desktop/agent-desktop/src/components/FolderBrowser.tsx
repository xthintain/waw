import { useEffect, useState } from 'react'
import {
  isAbsoluteRemotePath,
  isWindowsRemotePath,
  normalizeRemotePath,
  parentRemotePath,
  remoteCrumbs,
  remoteDriveOf,
} from '../lib/remote-path'
import { getHomeDir, listDirectory, parentDir, resolveStartDir, type FsEntry } from '../shell/fs'
import { setLastBrowseDir } from '../shell/pick-directory'
import {
  listRemoteDirectory,
  remoteDrives,
  remoteHomeDir,
  type RemoteDrive,
} from '../shell/ssh-discover'
import { getSshPassphrase } from '../settings/ssh-remote'

type FolderBrowserProps = {
  initialPath?: string
  /** SSH config alias. When set, the browser lists that machine, not this one. */
  sshHost?: string
  onSelect: (path: string) => void
  onCancel: () => void
}

export function FolderBrowser({ initialPath, sshHost, onSelect, onCancel }: FolderBrowserProps) {
  const [cwd, setCwd] = useState('')
  const [draft, setDraft] = useState('')
  const [entries, setEntries] = useState<FsEntry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [drives, setDrives] = useState<RemoteDrive[]>([])

  async function openPath(path: string) {
    setLoading(true)
    setError('')
    setSelected(null)
    try {
      const list = sshHost
        ? await listRemoteDirectory(sshHost, path, getSshPassphrase())
        : await listDirectory(path)
      setCwd(path)
      setDraft(path)
      setEntries(list)
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const relative = sshHost ? !isAbsoluteRemotePath(path) : !path.startsWith('/')
      const tip = relative
        ? `「${path}」不是绝对路径。`
        : raw.toLowerCase().includes('not found') || raw.includes('No such')
          ? `目录不存在或不可读：「${path}」。`
          : /outside allowed roots/i.test(raw)
            ? `远端没有挂载这个盘符或目录：「${path}」。`
            : raw.toLowerCase().includes('permission') || raw.includes('Permission')
              ? `没有权限访问：「${path}」。`
              : `无法打开「${path}」。`
      setError(`${tip}${raw && !tip.includes(raw) ? `（${raw}）` : ''}`)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let alive = true
    const wanted = initialPath?.trim() ?? ''
    const start = sshHost
      ? (async () => {
          if (wanted && isAbsoluteRemotePath(wanted)) return normalizeRemotePath(wanted)
          try {
            return await remoteHomeDir(sshHost, getSshPassphrase())
          } catch (homeError) {
            // No HOME to start from: the first mounted drive is the only
            // universal answer on a Windows host — `/` is a POSIX assumption.
            const list = await remoteDrives(sshHost, getSshPassphrase()).catch(() => [])
            if (list[0]) return list[0].path
            throw homeError
          }
        })()
      : resolveStartDir(initialPath)
    void start
      .then((path) => {
        if (!alive) return
        void openPath(path)
      })
      .catch((err) => {
        if (!alive) return
        setLoading(false)
        setError(`无法读取远端起始目录：${err instanceof Error ? err.message : String(err)}`)
      })
    return () => {
      alive = false
    }
    // only seed once when browser mounts
  }, [])

  // Windows keeps one root per drive: a browser that only knew `C:/` left `D:/`
  // unreachable. POSIX hosts answer with an empty list and get no switcher.
  useEffect(() => {
    if (!sshHost) return
    let alive = true
    void remoteDrives(sshHost, getSshPassphrase())
      .then((list) => {
        if (alive) setDrives(list)
      })
      .catch(() => {
        /* no drive list (POSIX host or probe failure): the path field still works */
      })
    return () => {
      alive = false
    }
  }, [sshHost])

  const parent = sshHost ? parentRemotePath(cwd) : parentDir(cwd)
  const crumbs = sshHost ? remoteCrumbs(cwd) : [{ label: '/', path: '/' }, ...localCrumbs(cwd)]

  return (
    <div className="folder-browser">
      <header className="folder-browser-head">
        <h2 id="desk-dialog-title">选择目录</h2>
        {sshHost ? <p className="folder-browser-sub">正在浏览 {sshHost} 上的目录</p> : null}
      </header>

      <div className="folder-toolbar">
        {/* A div, not a label: `.modal label` is a stacked form field (grid,
            top margin) and would push this switch out of the toolbar row. */}
        {drives.length > 1 && isWindowsRemotePath(cwd) ? (
          <div className="folder-drives" title="切换盘符">
            <select
              aria-label="盘符"
              value={remoteDriveOf(cwd)}
              disabled={loading}
              onChange={(event) => {
                const next = drives.find((drive) => drive.name === event.target.value)
                if (next) void openPath(next.path)
              }}
            >
              {drives.map((drive) => (
                <option key={drive.path} value={drive.name}>
                  {drive.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <button
          type="button"
          className="folder-icon-btn"
          title="上级"
          disabled={!parent || loading}
          onClick={() => parent && void openPath(parent)}
        >
          <UpIcon />
        </button>
        <button
          type="button"
          className="folder-icon-btn"
          title="家目录"
          disabled={loading}
          onClick={() =>
            void (sshHost ? remoteHomeDir(sshHost, getSshPassphrase()) : getHomeDir()).then(
              (home) => openPath(home),
            )
          }
        >
          <HomeIcon />
        </button>
        <form
          className="folder-path-form"
          onSubmit={(event) => {
            event.preventDefault()
            const next = draft.trim()
            const absolute = sshHost ? isAbsoluteRemotePath(next) : next.startsWith('/')
            if (!absolute) {
              setError('用绝对路径')
              return
            }
            void openPath(sshHost ? normalizeRemotePath(next) : next.replace(/\/+$/, '') || '/')
          }}
        >
          <input
            value={draft}
            aria-label="当前路径"
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="btn ghost browse-btn" disabled={loading}>
            转到
          </button>
        </form>
      </div>

      <nav className="folder-crumbs" aria-label="路径">
        {crumbs.map((crumb) => (
          <button
            key={crumb.path}
            type="button"
            onClick={() => void openPath(crumb.path)}
            disabled={loading}
          >
            {crumb.label}
          </button>
        ))}
      </nav>

      <div className="folder-list" role="listbox" aria-label="目录内容">
        {loading ? <p className="folder-empty">读取中…</p> : null}
        {!loading && entries.length === 0 ? <p className="folder-empty">空目录</p> : null}
        {!loading
          ? entries.map((entry) => {
              const active = selected === entry.path
              return (
                <button
                  key={entry.path}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={
                    entry.isDir ? (active ? 'folder-row on' : 'folder-row') : 'folder-row file'
                  }
                  disabled={!entry.isDir}
                  onClick={() => {
                    if (!entry.isDir) return
                    setSelected(entry.path)
                  }}
                  onDoubleClick={() => {
                    if (!entry.isDir) return
                    void openPath(entry.path)
                  }}
                >
                  <span className="folder-row-icon">
                    {entry.isDir ? <FolderIcon /> : <FileIcon />}
                  </span>
                  <span className="folder-row-name">{entry.name}</span>
                </button>
              )
            })
          : null}
      </div>

      {error ? <p className="form-error">{error}</p> : null}

      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={!cwd}
          onClick={() => {
            const target = selected ?? cwd
            if (!sshHost) setLastBrowseDir(target)
            onSelect(target)
          }}
        >
          选择此目录
        </button>
      </div>
    </div>
  )
}

/** Local crumbs keep their historical spelling; the root button is added by the caller. */
function localCrumbs(cwd: string): { label: string; path: string }[] {
  const parts = cwd === '/' ? [] : cwd.split('/').filter(Boolean)
  return parts.map((part, index) => ({
    label: part,
    path: `/${parts.slice(0, index + 1).join('/')}`,
  }))
}

function UpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

function HomeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M2.5 7.2 8 2.5l5.5 4.7V13a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V7.2z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function FolderIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.2 1.4H12.8A1.2 1.2 0 0 1 14 5.6v6.2A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8V4.2z"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  )
}

function FileIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M4.2 2.5h5.2L12 5.1v8.4a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M9.2 2.5V5h2.8" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}
