import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchModules,
  tuiSetModule,
} from '../../agent/tui-host-api'
import type { TuiModuleRow, TuiModulesView } from '../../agent/tui-types'

type ModuleFilter = 'all' | 'enabled' | 'disabled' | 'required'
type ModuleDomain = 'execution' | 'context' | 'other'

type ModuleMeta = {
  title: string
  domain: ModuleDomain
  namespace?: string
  icon: ReactNode
}

const DOMAIN_META: Record<ModuleDomain, { title: string; hint?: string }> = {
  execution: {
    title: '执行与质量守卫',
    hint: '关闭后仅停止向模型暴露对应工具，已有文件与记录保留',
  },
  context: {
    title: '上下文、生态与观测',
  },
  other: {
    title: '其他模块',
  },
}

const MODULE_META: Record<string, ModuleMeta> = {
  plan: {
    title: '计划模式',
    domain: 'execution',
    namespace: 'cmd::plan::*',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <path
          d="M2.5 4.5h11M2.5 8h11M2.5 11.5h7"
          fill="none"
          stroke="var(--accent)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  goal: {
    title: '会话目标',
    domain: 'execution',
    namespace: 'cmd::goal::*',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="5.5" fill="none" stroke="var(--accent)" strokeWidth="1.4" />
        <circle cx="8" cy="8" r="2" fill="var(--accent)" />
      </svg>
    ),
  },
  hooks: {
    title: '写入守卫 Hooks',
    domain: 'execution',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <path
          d="M3 8.5 6.4 11.8 13 4.8"
          fill="none"
          stroke="var(--ok)"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  'design-tree': {
    title: '执行树',
    domain: 'execution',
    namespace: 'cmd::design::*',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <path
          d="M4.5 2.5v11M4.5 6h7M4.5 10.5h7"
          fill="none"
          stroke="var(--warn)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  memory: {
    title: '知识图谱记忆',
    domain: 'context',
    namespace: 'mem::*',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <circle cx="5.2" cy="5.5" r="2.2" fill="currentColor" />
        <circle cx="11" cy="10.8" r="2.2" fill="currentColor" />
        <line x1="6.8" y1="7" x2="9.4" y2="9.3" stroke="currentColor" strokeWidth="1.35" />
      </svg>
    ),
  },
  attachment: {
    title: '附件注入',
    domain: 'context',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <path
          d="M5.5 11.2 10.8 5.9a2.2 2.2 0 1 0-3.1-3.1L2.9 7.6a3.4 3.4 0 0 0 4.8 4.8l5.2-5.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  'github-discover': {
    title: 'GitHub 生态发现',
    domain: 'context',
    namespace: 'github::*',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <polygon points="10.6,5.4 8.9,8.9 5.4,10.6 7.1,7.1" fill="currentColor" />
      </svg>
    ),
  },
  observability: {
    title: '回合观测日志',
    domain: 'context',
    icon: (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
        <path
          d="M2.5 11.5 5.5 7 8 9.2 11.2 4.5 13.5 8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
}

const DEFAULT_ICON = (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
    <rect
      x="3"
      y="3"
      width="10"
      height="10"
      rx="2.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    />
  </svg>
)

function hostModeLabel(view: TuiModulesView): string {
  if (view.via === 'manager' || view.via === 'core') return '宿主实时托管'
  if (view.via === 'fallback') return '宿主兼容托管'
  return view.via
}

export function ModulesPanel() {
  const [view, setView] = useState<TuiModulesView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [filter, setFilter] = useState<ModuleFilter>('all')
  const [query, setQuery] = useState('')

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
  const enabledCount = useMemo(() => rows.filter((r) => r.enabled !== false).length, [rows])
  const disabledCount = rows.length - enabledCount
  const requiredCount = useMemo(() => rows.filter((r) => Boolean(r.required)).length, [rows])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter((row) => {
      const on = row.enabled !== false
      if (filter === 'enabled' && !on) return false
      if (filter === 'disabled' && on) return false
      if (filter === 'required' && !row.required) return false
      if (!q) return true
      const meta = MODULE_META[row.id]
      const hay = [row.id, meta?.title ?? '', meta?.namespace ?? '', row.summary ?? '']
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [rows, filter, query])

  const grouped = useMemo(() => {
    const buckets: Record<ModuleDomain, TuiModuleRow[]> = {
      execution: [],
      context: [],
      other: [],
    }
    for (const row of filtered) {
      const domain = MODULE_META[row.id]?.domain ?? 'other'
      buckets[domain].push(row)
    }
    return (['execution', 'context', 'other'] as ModuleDomain[])
      .filter((domain) => buckets[domain].length > 0)
      .map((domain) => ({ domain, items: buckets[domain] }))
  }, [filtered])

  return (
    <section className="settings-section modules-panel">
      <header className="models-head">
        <div className="models-head-inline">
          <h3>模块</h3>
          {rows.length > 0 ? (
            <span className="modules-status-inline">
              <i className="dot on" aria-hidden />
              <span>
                {enabledCount} / {rows.length} 已启用
              </span>
              {view ? (
                <span
                  className="modules-via-muted"
                  title={view.reason ? `${view.via} · ${view.reason}` : view.via}
                >
                  · {hostModeLabel(view)}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
        <button type="button" className="text-action accent" onClick={() => void refresh()}>
          ↻ 刷新状态
        </button>
      </header>

      <div className="open-toolbar">
        <div className="underline-tabs" role="tablist" aria-label="模块筛选">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            className={filter === 'all' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setFilter('all')}
          >
            全部 <span>{rows.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'enabled'}
            className={filter === 'enabled' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setFilter('enabled')}
          >
            已启用 <span>{enabledCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'disabled'}
            className={filter === 'disabled' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setFilter('disabled')}
          >
            已停用 <span>{disabledCount}</span>
          </button>
          {requiredCount > 0 ? (
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'required'}
              className={filter === 'required' ? 'underline-tab on' : 'underline-tab'}
              onClick={() => setFilter('required')}
            >
              核心 <span>{requiredCount}</span>
            </button>
          ) : null}
        </div>

        <label className="inline-search modules-inline-search">
          <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
            <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path
              d="M9.2 9.2 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
          <input
            type="search"
            value={query}
            placeholder="筛选模块名称或能力…"
            aria-label="筛选模块"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.trim() ? (
            <button
              type="button"
              className="inline-search-clear"
              aria-label="清除搜索"
              onClick={() => setQuery('')}
            >
              ×
            </button>
          ) : null}
        </label>
      </div>

      {error ? <p className="settings-error">{error}</p> : null}

      {rows.length === 0 && !error ? <p className="settings-row-note">暂无模块数据</p> : null}

      {rows.length > 0 && filtered.length === 0 ? (
        <p className="settings-row-note models-empty">没有匹配的模块。</p>
      ) : null}

      <div className="modules-sections">
        {grouped.map(({ domain, items }) => (
          <div key={domain} className="modules-domain">
            <div className="modules-domain-head">
              <span className="modules-domain-title">{DOMAIN_META[domain].title}</span>
              {DOMAIN_META[domain].hint ? (
                <span className="modules-domain-hint">{DOMAIN_META[domain].hint}</span>
              ) : null}
            </div>
            <div className="modules-grid">
              {items.map((row) => {
                const on = row.enabled !== false
                const locked = Boolean(row.required)
                const meta = MODULE_META[row.id]
                return (
                  <div key={row.id} className={on ? 'module-item' : 'module-item off'}>
                    <span className="module-item-icon">{meta?.icon ?? DEFAULT_ICON}</span>
                    <div className="module-item-body">
                      <div className="module-item-head">
                        <span className="module-item-titles">
                          <strong className="module-item-name">{meta?.title ?? row.id}</strong>
                          {meta ? <code className="module-item-id">{row.id}</code> : null}
                          {locked ? <span className="module-item-core">· 核心</span> : null}
                        </span>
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
                      {row.summary ? <p className="module-item-desc">{row.summary}</p> : null}
                      {meta?.namespace ? (
                        <code className="module-item-ns">{meta.namespace}</code>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {view?.groups?.length ? (
        <div className="modules-groups">
          <div className="modules-domain-head">
            <span className="modules-domain-title">模块分组</span>
          </div>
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
