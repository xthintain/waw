import { useCallback, useEffect, useState } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchModules,
  tuiSetModule,
} from '../../agent/tui-host-api'
import type { TuiModuleRow, TuiModulesView } from '../../agent/tui-types'

export function ModulesPanel() {
  const [view, setView] = useState<TuiModulesView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setError('TUI host 未连接（请先 pnpm --filter @waw/tui host）')
      setView(null)
      return
    }
    setError('')
    const next = await tuiFetchModules()
    setView(next)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const toggle = async (row: TuiModuleRow) => {
    if (row.required) return
    setBusy(row.id)
    try {
      const ok = await tuiSetModule(row.id, !row.enabled)
      if (!ok) setError(`切换 ${row.id} 失败`)
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const rows = view?.modules ?? []

  return (
    <section className="settings-section modules-panel">
      <header className="settings-section-head">
        <div className="settings-section-copy">
          <h3>模块</h3>
          <p className="settings-row-note">
            对齐 TUI <code>/modules</code>：可选模块可开关，必需模块不可关。
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </header>

      {error ? <p className="settings-error">{error}</p> : null}
      {view ? (
        <p className="settings-row-note modules-via">
          来源：{view.via}
          {view.reason ? ` · ${view.reason}` : ''}
        </p>
      ) : null}

      {rows.length === 0 && !error ? <p className="settings-row-note">暂无模块数据</p> : null}

      <div className="modules-list">
        {rows.map((row) => {
          const on = row.enabled !== false
          const locked = Boolean(row.required)
          return (
            <div key={row.id} className="settings-row modules-row">
              <div className="settings-row-copy">
                <span className="settings-row-label">
                  {row.id}
                  {locked ? <i className="chip warn">必需</i> : null}
                </span>
                {row.summary ? <span className="settings-row-note">{row.summary}</span> : null}
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={row.id}
                  className={on ? 'switch on' : 'switch'}
                  disabled={locked || busy === row.id}
                  onClick={() => void toggle(row)}
                >
                  <span />
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {view?.groups?.length ? (
        <div className="modules-groups">
          <h4 className="settings-subhead">分组</h4>
          {view.groups.map((g) => (
            <div key={g.id} className="settings-row">
              <div className="settings-row-copy">
                <span className="settings-row-label">{g.id}</span>
                <span className="settings-row-note">{g.members.join(', ')}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}
