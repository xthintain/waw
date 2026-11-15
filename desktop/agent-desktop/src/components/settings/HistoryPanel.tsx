import { useCallback, useEffect, useState } from 'react'
import { messagesFromTuiBlocks } from '../../agent/tui-history'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchSessions,
  tuiResume,
} from '../../agent/tui-host-api'
import type { TuiSessionMeta } from '../../agent/tui-types'
import { emptySession } from '../../fixtures'
import { useDesktop } from '../../store'

export function HistoryPanel() {
  const { state, dispatch, session } = useDesktop()
  const [rows, setRows] = useState<TuiSessionMeta[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setError('TUI host 未连接')
      setRows([])
      return
    }
    setError('')
    setRows(await tuiFetchSessions())
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const resume = async (id: string) => {
    setBusy(id)
    try {
      const loaded = await tuiResume(id)
      if (!loaded.ok || !loaded.blocks) {
        setError(loaded.message || '恢复失败')
        return
      }
      const messages = messagesFromTuiBlocks(loaded.blocks)
      const next = {
        ...emptySession(session.projectId, loaded.title || '已恢复会话'),
        id,
        messages,
        updatedAt: Date.now(),
      }
      const exists = state.sessions.some((s) => s.id === id)
      if (exists) {
        dispatch({ type: 'replace-messages', sessionId: id, messages })
        dispatch({ type: 'select-session', id })
      } else {
        dispatch({ type: 'add-session', session: next })
      }
      dispatch({ type: 'dialog', dialog: null })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="settings-section">
      <header className="settings-section-head">
        <h3>会话历史</h3>
        <p>TUI 本地 JSONL（~/.waw/tui/sessions）。/resume &lt;id&gt; 同等效果。</p>
        <button type="button" className="ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </header>
      {error ? <p className="settings-error">{error}</p> : null}
      <ul className="history-list">
        {rows.map((row) => (
          <li key={row.id} className="history-row">
            <div>
              <strong>{row.title || '(untitled)'}</strong>
              <span>
                {row.id.slice(0, 8)}… · {new Date(row.updatedAt).toLocaleString()}
              </span>
            </div>
            <button type="button" disabled={busy === row.id} onClick={() => void resume(row.id)}>
              恢复
            </button>
          </li>
        ))}
      </ul>
      {rows.length === 0 && !error ? <p className="settings-hint">暂无已保存会话</p> : null}
    </section>
  )
}
