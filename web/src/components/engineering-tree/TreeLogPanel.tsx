import { useEffect, useState } from 'react'
import { getRecentLogs, subscribeLogs, type LogRecord } from '../../shared/logger'

const HIDDEN_FIELD = /^(ts|level|module|msg|layer|detail|stack|root|primaryRoot)$/i

function fieldLine(record: LogRecord): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(record)) {
    if (HIDDEN_FIELD.test(key) || value === undefined || typeof value === 'function') continue
    if (/path/i.test(key)) continue
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    if (!text) continue
    parts.push(`${key}=${text}`)
  }
  return parts.join(' ')
}

export function TreeLogPanel() {
  const [open, setOpen] = useState(false)
  const [records, setRecords] = useState<LogRecord[]>(() => getRecentLogs())

  useEffect(() => subscribeLogs((next) => setRecords(next.slice())), [])

  const recent = records.slice(-80).reverse()

  return (
    <div className="gemini-tree__log-wrap">
      <button
        type="button"
        className="gemini-tree__log-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>运行日志</span>
        <span className="gemini-tree__log-count">{open ? '收起' : `${records.length} 条`}</span>
      </button>
      {open ? (
        <ol className="gemini-tree__log" aria-label="工程树运行日志">
          {recent.length === 0 ? (
            <li className="gemini-tree__log-item gemini-tree__log-item--muted">暂无日志</li>
          ) : (
            recent.map((record, index) => (
              <li
                key={`${record.ts}-${record.module}-${record.msg}-${index}`}
                className={`gemini-tree__log-item gemini-tree__log-item--${record.level}`}
              >
                <span className="gemini-tree__log-meta">
                  {record.ts.slice(11, 19)} {record.level} {record.module}
                </span>
                <span>{record.msg}</span>
                {fieldLine(record) ? (
                  <span className="gemini-tree__log-fields">{fieldLine(record)}</span>
                ) : null}
              </li>
            ))
          )}
        </ol>
      ) : null}
    </div>
  )
}
