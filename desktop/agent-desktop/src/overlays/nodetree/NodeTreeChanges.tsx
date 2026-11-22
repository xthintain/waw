/**
 * The change list of one node (or of a comparison).
 *
 * Counts come from the host; a root node has a manifest but no diff, so its
 * files are listed as additions with sizes only. A click opens the diff
 * drawer below the list for that path.
 */
import type { TuiTreeChangeFile } from '../../agent/tui-types'

export type ChangesState = {
  loading: boolean
  error: string
  files: TuiTreeChangeFile[]
  additions: number
  deletions: number
  empty: boolean
}

export function emptyChanges(): ChangesState {
  return { loading: false, error: '', files: [], additions: 0, deletions: 0, empty: true }
}

const STATUS_MARK: Record<TuiTreeChangeFile['status'], string> = {
  added: 'a',
  modified: 'm',
  deleted: 'd',
  conflict: 'm',
}

const STATUS_CHAR: Record<TuiTreeChangeFile['status'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  conflict: '!',
}

export function ChangeFileList({
  files,
  selectedPath,
  onOpen,
}: {
  files: TuiTreeChangeFile[]
  selectedPath?: string | null
  onOpen: (file: TuiTreeChangeFile) => void
}) {
  if (files.length === 0) return null
  return (
    <ul className="nodetree-files">
      {files.map((file) => (
        <li key={file.path}>
          <button
            type="button"
            className={[
              'nodetree-file',
              file.status === 'conflict' ? 'conflict' : '',
              selectedPath === file.path ? 'open' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => onOpen(file)}
            title={file.path}
          >
            <span className={`nodetree-st ${STATUS_MARK[file.status]}`}>
              {STATUS_CHAR[file.status]}
            </span>
            <span className="nodetree-path">{file.path}</span>
            <span className="nodetree-num">
              {file.additions ? `+${file.additions}` : ''}
              {file.additions && file.deletions ? ' ' : ''}
              {file.deletions ? `−${file.deletions}` : ''}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

export function NodeTreeChanges({
  changes,
  selectedPath,
  onOpen,
}: {
  changes: ChangesState
  selectedPath?: string | null
  onOpen: (file: TuiTreeChangeFile) => void
}) {
  return (
    <section className="nodetree-section">
      <div className="nodetree-sec-head">
        <h4>变更</h4>
        {!changes.loading && !changes.error ? (
          <span className="nodetree-stat">
            {changes.files.length} 文件{' '}
            {changes.additions ? <b className="plus">+{changes.additions}</b> : null}{' '}
            {changes.deletions ? <b className="minus">−{changes.deletions}</b> : null}
          </span>
        ) : null}
      </div>
      {changes.loading ? <p className="nodetree-muted">读取中…</p> : null}
      {changes.error ? <p className="nodetree-error-inline">{changes.error}</p> : null}
      {!changes.loading && !changes.error && changes.files.length === 0 ? (
        <p className="nodetree-muted">无文件变更</p>
      ) : null}
      <ChangeFileList files={changes.files} selectedPath={selectedPath} onOpen={onOpen} />
    </section>
  )
}
