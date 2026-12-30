// 设置 → 插件 → 折叠诊断日志面板：合并展示宿主与桌面 UI 两端插件日志。
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { tuiClearPluginLogs, tuiFetchPluginLogs } from '../../agent/tui-host-api'
import {
  clearPluginUiLogs,
  getPluginLogs,
  subscribePluginLogs,
  type PluginLogEntry,
  type PluginLogLevel,
  type PluginLogSide,
} from '../../plugin/plugin-log-store'
import {
  filterPluginLogs,
  formatPluginLogTime,
  formatPluginLogsJsonl,
  mergePluginLogs,
} from '../../lib/plugin-logs'

const HOST_LOG_LIMIT = 500
const COPY_NOTE_MS = 2000

const SIDE_OPTIONS: ReadonlyArray<{ value: 'all' | PluginLogSide; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'host', label: 'Host' },
  { value: 'ui', label: 'UI' },
]

const LEVEL_OPTIONS: ReadonlyArray<{ value: 'all' | PluginLogLevel; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'error', label: 'Error' },
  { value: 'warn', label: 'Warn' },
  { value: 'info', label: 'Info' },
  { value: 'debug', label: 'Debug' },
]

function levelChipClass(level: PluginLogLevel): string {
  if (level === 'error') return 'chip err'
  if (level === 'warn') return 'chip warn'
  return 'chip'
}

export function PluginLogPanel() {
  const uiLogs = useSyncExternalStore(subscribePluginLogs, getPluginLogs)
  const [open, setOpen] = useState(false)
  const [hostLogs, setHostLogs] = useState<PluginLogEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [hostError, setHostError] = useState('')
  const [copyNote, setCopyNote] = useState('')
  const [side, setSide] = useState<'all' | PluginLogSide>('all')
  const [level, setLevel] = useState<'all' | PluginLogLevel>('all')
  const [query, setQuery] = useState('')
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const mountedRef = useRef(true)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const showCopyNote = useCallback((note: string) => {
    setCopyNote(note)
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null
      if (mountedRef.current) setCopyNote('')
    }, COPY_NOTE_MS)
  }, [])

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    setLoading(true)
    setHostError('')
    const res = await tuiFetchPluginLogs({ limit: HOST_LOG_LIMIT })
    if (!mountedRef.current || seq !== refreshSeqRef.current) return
    setLoading(false)
    if (!res.ok) {
      setHostError(res.reason ? `宿主日志拉取失败：${res.reason}` : '宿主日志拉取失败')
      return
    }
    setHostLogs(res.logs)
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
  }, [open, refresh])

  const merged = useMemo(() => mergePluginLogs(hostLogs, uiLogs), [hostLogs, uiLogs])
  const filtered = useMemo(
    () => filterPluginLogs(merged, { side, level, query }),
    [merged, side, level, query],
  )

  const counts = useMemo(() => {
    let error = 0
    let warn = 0
    for (const entry of merged) {
      if (entry.level === 'error') error += 1
      else if (entry.level === 'warn') warn += 1
    }
    return { error, warn }
  }, [merged])

  const handleCopyAll = useCallback(async () => {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      showCopyNote('剪贴板不可用')
      return
    }
    try {
      await clipboard.writeText(formatPluginLogsJsonl(filtered))
      if (mountedRef.current) showCopyNote('已复制')
    } catch {
      if (mountedRef.current) showCopyNote('复制失败')
    }
  }, [filtered, showCopyNote])

  const handleClear = useCallback(async () => {
    clearPluginUiLogs()
    setHostLogs([])
    setExpandedIds(new Set())
    setHostError('')
    setLoading(true)
    const res = await tuiClearPluginLogs()
    if (!mountedRef.current) return
    setLoading(false)
    if (!res.ok) {
      setHostError(res.reason ? `宿主日志清空失败：${res.reason}` : '宿主日志清空失败')
    }
  }, [])

  const toggleDetail = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  return (
    <section className={open ? 'plugin-log-panel open' : 'plugin-log-panel'} aria-label="插件日志">
      <button
        type="button"
        className="plugin-log-head"
        aria-expanded={open}
        aria-controls="plugin-log-body"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="plugin-log-head-title">
          <span className="plugin-log-chevron" aria-hidden>
            {open ? '▾' : '▸'}
          </span>
          <span>插件日志</span>
          <i className="chip">{merged.length}</i>
          {counts.error > 0 ? <i className="chip err">{counts.error} 错误</i> : null}
          {counts.warn > 0 ? <i className="chip warn">{counts.warn} 警告</i> : null}
        </span>
        <span className="plugin-log-head-hint">{open ? '收起' : '展开查看'}</span>
      </button>

      {open ? (
        <div id="plugin-log-body" className="plugin-log-body">
          <div className="plugin-log-controls">
            <div className="seg-row plugin-log-seg" role="group" aria-label="日志端侧">
              {SIDE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={side === opt.value ? 'seg on' : 'seg'}
                  aria-pressed={side === opt.value}
                  onClick={() => setSide(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="seg-row plugin-log-seg" role="group" aria-label="日志级别">
              {LEVEL_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={level === opt.value ? 'seg on' : 'seg'}
                  aria-pressed={level === opt.value}
                  onClick={() => setLevel(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <input
              className="theme-field plugin-log-search"
              type="search"
              value={query}
              placeholder="搜索插件、阶段或消息…"
              aria-label="搜索插件日志"
              onChange={(event) => setQuery(event.target.value)}
            />

            <div className="plugin-log-actions">
              <button
                type="button"
                className="btn ghost"
                disabled={loading}
                onClick={() => void refresh()}
              >
                {loading ? '刷新中…' : '刷新'}
              </button>
              <button type="button" className="btn ghost" onClick={() => void handleCopyAll()}>
                {copyNote || '复制全部'}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={loading}
                onClick={() => void handleClear()}
              >
                清空
              </button>
            </div>
          </div>

          {hostError ? <p className="settings-error plugin-log-error">{hostError}</p> : null}

          <div className="plugin-log-list" role="log" aria-live="polite">
            {merged.length === 0 ? (
              <p className="settings-row-note plugin-log-empty">暂无插件日志。</p>
            ) : filtered.length === 0 ? (
              <p className="settings-row-note plugin-log-empty">没有匹配的插件日志。</p>
            ) : (
              filtered.map((entry) => {
                const isExpanded = expandedIds.has(entry.id)
                return (
                  <article key={entry.id} className={`plugin-log-row level-${entry.level}`}>
                    <div className="plugin-log-meta">
                      <time className="plugin-log-time">{formatPluginLogTime(entry.ts)}</time>
                      <i className="chip plugin-log-side">{entry.side.toUpperCase()}</i>
                      <i className={levelChipClass(entry.level)}>{entry.level}</i>
                      <span className="plugin-log-stage">{entry.stage}</span>
                      {entry.plugin ? (
                        <span className="plugin-log-name">{entry.plugin}</span>
                      ) : null}
                      {entry.durationMs !== undefined ? (
                        <span className="plugin-log-dur">{entry.durationMs}ms</span>
                      ) : null}
                      {entry.detail !== undefined ? (
                        <button
                          type="button"
                          className="plugin-log-detail-toggle"
                          aria-expanded={isExpanded}
                          onClick={() => toggleDetail(entry.id)}
                        >
                          {isExpanded ? '收起' : '详情'}
                        </button>
                      ) : null}
                    </div>
                    <p className="plugin-log-msg">{entry.message}</p>
                    {entry.detail !== undefined && isExpanded ? (
                      <pre className="plugin-log-detail">{entry.detail}</pre>
                    ) : null}
                  </article>
                )
              })
            )}
          </div>
        </div>
      ) : null}
    </section>
  )
}
