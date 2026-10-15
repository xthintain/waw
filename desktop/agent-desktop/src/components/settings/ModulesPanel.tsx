import { useCallback, useEffect, useState } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchModules,
  tuiSetModule,
} from '../../agent/tui-bridge'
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

  return (
    <section className="settings-section">
      <header className="settings-section-head">
        <h3>模块</h3>
        <p>对齐 TUI `/modules`：可选模块可开关，必需模块不可关。</p>
        <button type="button" className="ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </header>
      {error ? <p className="settings-error">{error}</p> : null}
      {view ? (
        <p className="settings-hint">
          来源：{view.via}
          {view.reason ? ` · ${view.reason}` : ''}
        </p>
      ) : null}
      <ul className="modules-list">
        {(view?.modules ?? []).map((row) => (
          <li key={row.id} className="modules-row">
            <div>
              <strong>{row.id}</strong>
              {row.summary ? <span>{row.summary}</span> : null}
              {row.required ? <em>必需</em> : null}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={row.enabled !== false}
              disabled={!!row.required || busy === row.id}
              onClick={() => void toggle(row)}
            >
              {row.enabled === false ? '关' : '开'}
            </button>
          </li>
        ))}
      </ul>
      {view?.groups?.length ? (
        <div className="modules-groups">
          <h4>分组</h4>
          {view.groups.map((g) => (
            <p key={g.id}>
              <strong>{g.id}</strong>：{g.members.join(', ')}
            </p>
          ))}
        </div>
      ) : null}
    </section>
  )
}
