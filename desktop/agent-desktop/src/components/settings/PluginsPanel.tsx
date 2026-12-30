// 设置 → 插件：内核/浏览器两半的插件、Hub 的 MCP tool server 与 skill 书
// 合成一张清单（分类 + 搜索 + 翻页），下面是 skill 安装市场。
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { setPluginEnabled, useHostPluginFiles, usePluginEntries } from '../../plugin/backend/boot'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchPlugins,
  tuiServerControl,
} from '../../agent/tui-host-api'
import { getPluginsVersion, subscribePluginsUpdated } from '../../agent/host-events'
import type { TuiServerRow } from '../../agent/tui-types'
import {
  buildPluginCatalog,
  filterPluginCatalog,
  paginatePluginCatalog,
  pluginKindCounts,
  pluginKindLabel,
  PLUGIN_KIND_ORDER,
  type PluginKindFilter,
} from '../../lib/plugin-catalog'
import { PluginLogPanel } from './PluginLogPanel'
import { SkillMarketPanel } from './SkillMarketPanel'

const PAGE_SIZE = 12

const FILTERS: PluginKindFilter[] = ['all', ...PLUGIN_KIND_ORDER]

export function PluginsPanel() {
  const hostRows = useHostPluginFiles()
  const uiRows = usePluginEntries()
  const [servers, setServers] = useState<TuiServerRow[]>([])
  const [hubNote, setHubNote] = useState('')
  const [hubError, setHubError] = useState('')
  const [busyId, setBusyId] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<PluginKindFilter>('all')
  const [page, setPage] = useState(0)
  // Another window switched a plugin off: the host pushes `plugins_updated`,
  // and the hub list re-fetches instead of waiting for a reload.
  const pluginsVersion = useSyncExternalStore(subscribePluginsUpdated, getPluginsVersion)

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setHubNote('TUI host 未连接 — 内核半（tools/MCP）不可用，仅本地 UI fallback')
      setServers([])
      return
    }
    setHubNote('')
    setServers(await tuiFetchPlugins())
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, pluginsVersion])

  const control = async (id: string, op: 'toggle' | 'remove') => {
    setBusyId(id)
    setHubError('')
    const r = await tuiServerControl(id, op)
    setBusyId('')
    if (!r.ok) {
      setHubError(r.reason ?? '操作失败')
      return
    }
    await refresh()
  }

  const catalog = useMemo(
    () => buildPluginCatalog({ hostFiles: hostRows, uiEntries: uiRows, servers }),
    [hostRows, uiRows, servers],
  )
  const counts = useMemo(() => pluginKindCounts(catalog), [catalog])
  const filtered = useMemo(() => filterPluginCatalog(catalog, kind, query), [catalog, kind, query])
  const { page: safePage, pageCount, pageItems } = paginatePluginCatalog(filtered, page, PAGE_SIZE)

  const changeQuery = (next: string) => {
    setQuery(next)
    setPage(0)
  }

  const changeKind = (next: PluginKindFilter) => {
    setKind(next)
    setPage(0)
  }

  return (
    <>
      <h4 className="settings-subhead">已安装</h4>

      <div className="tools-toolbar plugin-toolbar">
        <div className="catalog-search tools-search">
          <svg
            className="catalog-search-icon"
            width="14"
            height="14"
            viewBox="0 0 14 14"
            aria-hidden
          >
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
            className="theme-field catalog-search-input"
            type="search"
            value={query}
            placeholder="搜索名称、分类或状态…"
            aria-label="搜索插件"
            onChange={(event) => changeQuery(event.target.value)}
          />
          {query.trim() ? (
            <button
              type="button"
              className="catalog-search-clear"
              aria-label="清除搜索"
              onClick={() => changeQuery('')}
            >
              清除
            </button>
          ) : null}
        </div>
      </div>

      <div className="seg-row plugin-filters" role="group" aria-label="插件分类">
        {FILTERS.map((filter) => (
          <button
            key={filter}
            type="button"
            className={kind === filter ? 'seg on' : 'seg'}
            aria-pressed={kind === filter}
            onClick={() => changeKind(filter)}
          >
            {filter === 'all' ? '全部' : pluginKindLabel(filter)} · {counts[filter]}
          </button>
        ))}
      </div>

      {hubNote ? <p className="settings-error">{hubNote}</p> : null}
      {hubError ? <p className="settings-error">{hubError}</p> : null}

      {catalog.length === 0 ? (
        <p className="settings-row-note">没有插件。</p>
      ) : pageItems.length === 0 ? (
        <p className="settings-row-note">没有匹配的插件。</p>
      ) : (
        pageItems.map((item) => (
          <div key={item.key} className="settings-row plugin-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">
                <i className={item.enabled ? 'dot on' : 'dot'} />
                {item.name}
                <i className="chip">{pluginKindLabel(item.kind)}</i>
                <i className={item.enabled ? 'chip ok' : 'chip'}>{item.state}</i>
              </span>
              <span className="settings-row-note">{item.note}</span>
              {item.description ? (
                <span className="settings-row-note">{item.description}</span>
              ) : null}
            </div>
            <div className="settings-row-control">
              {item.source === 'server' && item.canRemove ? (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busyId === item.serverId}
                  onClick={() => void control(item.serverId ?? '', 'remove')}
                >
                  删除
                </button>
              ) : null}
              {item.source === 'plugin' ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.enabled}
                  aria-label={item.name}
                  className={item.enabled ? 'switch on' : 'switch'}
                  onClick={() => void setPluginEnabled(item.name, !item.enabled)}
                >
                  <span />
                </button>
              ) : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.enabled}
                  aria-label={`${item.name} 启用`}
                  className={item.enabled ? 'switch on' : 'switch'}
                  disabled={busyId === item.serverId}
                  onClick={() => void control(item.serverId ?? '', 'toggle')}
                >
                  <span />
                </button>
              )}
            </div>
          </div>
        ))
      )}

      {filtered.length > 0 && pageCount > 1 ? (
        <div className="catalog-pager plugin-pager">
          <button
            type="button"
            className="btn ghost"
            disabled={safePage <= 0}
            onClick={() => setPage(Math.max(0, safePage - 1))}
          >
            上一页
          </button>
          <span className="catalog-pager-dots" aria-label="页码">
            {Array.from({ length: pageCount }, (_, pageIndex) => (
              <button
                key={pageIndex}
                type="button"
                className={pageIndex === safePage ? 'on' : undefined}
                aria-current={pageIndex === safePage ? 'page' : undefined}
                onClick={() => setPage(pageIndex)}
              >
                {pageIndex + 1}
              </button>
            ))}
          </span>
          <button
            type="button"
            className="btn ghost"
            disabled={safePage >= pageCount - 1}
            onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
          >
            下一页
          </button>
        </div>
      ) : null}

      <h4 className="settings-subhead">诊断日志</h4>
      <PluginLogPanel />

      <h4 className="settings-subhead">安装 skill</h4>
      <SkillMarketPanel onInstalled={() => void refresh()} />
    </>
  )
}
