// 目录树选择器：新建/编辑工作区时选绝对路径。
// 通过后端 /workspaces/browse 浏览目录；可在当前目录创建一个单层子目录。
import { useEffect, useState } from 'react'
import { formatApiError, workspacesApi } from '../services/api'
import { Modal } from './models/ModelHubUi'

interface DirectoryPickerProps {
  open: boolean
  initialPath?: string
  title?: string
  allowCreate?: boolean
  onConfirm: (path: string) => void
  onClose: () => void
}

export function DirectoryPicker({
  open,
  initialPath,
  title = '选择工作区目录',
  allowCreate = true,
  onConfirm,
  onClose,
}: DirectoryPickerProps) {
  const [path, setPath] = useState<string>(initialPath || '/')
  const [dirs, setDirs] = useState<Array<{ path: string; name: string }>>([])
  const [parent, setParent] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [newDirectoryName, setNewDirectoryName] = useState('')
  const [creatingDirectory, setCreatingDirectory] = useState(false)

  useEffect(() => {
    if (!open) return
    setPath(initialPath && initialPath !== '' ? initialPath : '/')
    setNewDirectoryName('')
  }, [open, initialPath])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void workspacesApi
      .browse(path)
      .then((r) => {
        if (cancelled) return
        if (!r.ok) {
          setError(r.error ?? '无法读取目录')
          setDirs([])
          return
        }
        setDirs(r.directories)
        setParent(r.parent ?? null)
      })
      .catch((err) => {
        if (cancelled) return
        setError(formatApiError(err))
        setDirs([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, path])

  async function createDirectory(): Promise<void> {
    const name = newDirectoryName.trim()
    if (!name || creatingDirectory) return
    setCreatingDirectory(true)
    setError(null)
    try {
      const created = await workspacesApi.createDirectory({ parentPath: path, name })
      setNewDirectoryName('')
      setPath(created.path)
    } catch (err) {
      setError(formatApiError(err))
    } finally {
      setCreatingDirectory(false)
    }
  }

  if (!open) return null

  const crumbs = path.split('/').filter(Boolean)
  const canCreateDirectory = Boolean(newDirectoryName.trim()) && !creatingDirectory && !loading

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
            disabled={creatingDirectory}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-50"
            disabled={creatingDirectory || !path}
            onClick={() => path && onConfirm(path)}
          >
            选择此目录
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-1 font-mono text-xs text-gray-600">
          <button type="button" className="hover:underline" onClick={() => setPath('/')}>
            /
          </button>
          {crumbs.map((c, i) => {
            const p = '/' + crumbs.slice(0, i + 1).join('/')
            return i === crumbs.length - 1 ? (
              <span key={p} className="font-medium text-gray-800">
                {c}
              </span>
            ) : (
              <button key={p} type="button" className="hover:underline" onClick={() => setPath(p)}>
                {c}
              </button>
            )
          })}
        </div>

        {parent ? (
          <button
            type="button"
            className="text-xs text-sky-600 hover:underline"
            disabled={creatingDirectory}
            onClick={() => setPath(parent)}
          >
            ↑ 上级
          </button>
        ) : null}

        {allowCreate ? (
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <label
              className="block text-xs font-medium text-gray-700"
              htmlFor="workspace-new-directory"
            >
              在当前目录新建文件夹
            </label>
            <div className="mt-2 flex gap-2">
              <input
                id="workspace-new-directory"
                className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-sky-400"
                value={newDirectoryName}
                disabled={creatingDirectory || loading}
                placeholder="文件夹名称"
                onChange={(event) => setNewDirectoryName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void createDirectory()
                  }
                }}
              />
              <button
                type="button"
                className="shrink-0 rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm text-sky-700 hover:bg-sky-50 disabled:opacity-50"
                disabled={!canCreateDirectory}
                onClick={() => void createDirectory()}
              >
                {creatingDirectory ? '创建中…' : '新建文件夹'}
              </button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700"
            role="alert"
          >
            {error}
          </p>
        ) : null}

        <div className="max-h-60 overflow-y-auto rounded-lg border border-gray-200">
          {loading ? (
            <p className="px-3 py-4 text-center text-xs text-gray-400">加载中…</p>
          ) : dirs.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-gray-400">（无子目录）</p>
          ) : (
            <ul>
              {dirs.map((d) => (
                <li key={d.path}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-gray-700 hover:bg-sky-50"
                    disabled={creatingDirectory}
                    onClick={() => setPath(d.path)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="h-4 w-4 shrink-0 text-amber-500"
                      fill="currentColor"
                    >
                      <path d="M3 5a2 2 0 012-2h5l2 2h7a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
                    </svg>
                    <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="text-[11px] leading-relaxed text-gray-400">
          {allowCreate
            ? '单击子目录进入；也可在当前目录创建文件夹。点「选择此目录」以当前所在目录作为工作区根。'
            : '单击子目录进入。点「选择此目录」打开当前已有目录作为工程树项目。'}
        </p>
      </div>
    </Modal>
  )
}
