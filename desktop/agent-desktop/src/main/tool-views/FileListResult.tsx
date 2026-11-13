import { formatBytes, type FileListResultView } from '../../lib/tool-result-view'
import { ResultFailure } from './ResultFailure'

/**
 * 目录列表（`fs::list_dir` / `bdy::ls`）：目录带尾斜杠、文件给大小与日期。
 * 时间字段在两端含义不同（ISO 字符串 / Unix 秒），lib 已归一成日期，这里只排版。
 */
export function FileListResult({ view }: { view: FileListResultView }) {
  if (view.error) {
    return (
      <div className="tv tv-files" data-tone="err">
        <ResultFailure
          reason={view.error}
          next="确认路径在工作区内；先用 fs::stat_path 看它是否存在。"
        />
      </div>
    )
  }

  return (
    <div className="tv tv-files" data-tone="ok">
      <div className="tv-meta">
        {view.path ? <code className="tv-path">{view.path}</code> : null}
        <span className="tv-chip">{view.entries.length} 项</span>
      </div>

      {view.entries.length > 0 ? (
        <ul className="tv-list tv-entries">
          {view.entries.map((entry) => (
            <li className="tv-entry" key={entry.name} data-kind={entry.isDir ? 'dir' : 'file'}>
              <span className="tv-entry-name">
                {entry.name}
                {entry.isDir ? '/' : ''}
              </span>
              {!entry.isDir && entry.size !== null ? (
                <span className="tv-entry-size">{formatBytes(entry.size)}</span>
              ) : null}
              {entry.modTime ? <span className="tv-entry-date">{entry.modTime}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="tv-empty">目录为空。</p>
          <p className="tv-next">下一步：确认路径是否正确，或换个上层目录再列一次。</p>
        </>
      )}
    </div>
  )
}
