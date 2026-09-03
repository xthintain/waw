// 插件市场 · 插件管理器 Hub：插件工具 + 工作流运行。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PluginHubEntry } from '@waw/shared-types'
import { pluginHubApi } from '../../services/api'
import { useUiStore } from '../../stores/ui.store'
import { TabPane } from '../ui/ViewPane'
import { ConfigDialog } from './ConfigDialog'
import { InstallDialog } from './InstallDialog'
import { PluginDialog } from './PluginDialog'
import { PluginEntryCard } from './PluginEntryCard'
import { type FilterKind, KIND_LABEL } from './pluginConstants'
import { ToolList } from './ToolList'
import { WorkflowRunPanel } from './WorkflowRunPanel'
import { ConfirmDialog } from '../ui/ConfirmDialog'

type HubTab = 'plugins' | 'workflow-run'

export function PluginManager() {
  const pluginHubFilter = useUiStore((s) => s.pluginHubFilter)
  const pluginHubEpoch = useUiStore((s) => s.pluginHubEpoch)
  const epochRef = useRef(0)
  const [hubTab, setHubTab] = useState<HubTab>('plugins')
  const [entries, setEntries] = useState<PluginHubEntry[]>([])
  const [filter, setFilter] = useState<FilterKind>(pluginHubFilter)
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [installOpen, setInstallOpen] = useState(false)
  const [configEntry, setConfigEntry] = useState<PluginHubEntry | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [reloadingId, setReloadingId] = useState<string | null>(null)
  const [seenWorkflowRun, setSeenWorkflowRun] = useState(false)
  const [pendingRemove, setPendingRemove] = useState<PluginHubEntry | null>(null)
  const hasLoadedRef = useRef(false)

  useEffect(() => {
    setFilter(pluginHubFilter)
  }, [pluginHubFilter])

  const refreshList = useCallback(async () => {
    const soft = hasLoadedRef.current
    if (soft) setRefreshing(true)
    else setInitialLoading(true)
    setErr(null)
    try {
      setEntries(await pluginHubApi.list())
      hasLoadedRef.current = true
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setInitialLoading(false)
      setRefreshing(false)
    }
  }, [])

  const reloadOneEntry = useCallback(async (id: string) => {
    setReloadingId(id)
    setErr(null)
    try {
      if (id !== 'hub:builtin' && !id.startsWith('env:')) {
        await pluginHubApi.reloadOne(id)
      }
      setEntries(await pluginHubApi.list())
      hasLoadedRef.current = true
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
      try {
        setEntries(await pluginHubApi.list())
        hasLoadedRef.current = true
      } catch {
        // ignore
      }
    } finally {
      setReloadingId(null)
    }
  }, [])

  const afterInstall = useCallback(
    async (installedId?: string) => {
      setInstallOpen(false)
      if (installedId) {
        await reloadOneEntry(installedId)
      } else {
        await refreshList()
      }
    },
    [reloadOneEntry, refreshList],
  )

  useEffect(() => {
    void refreshList()
  }, [refreshList])

  // 后端插件/工具集合变更（install/import/reload/load_tools）后自动刷新
  useEffect(() => {
    if (pluginHubEpoch === 0) return
    if (epochRef.current === pluginHubEpoch) return
    epochRef.current = pluginHubEpoch
    void refreshList()
  }, [pluginHubEpoch, refreshList])

  useEffect(() => {
    if (hubTab === 'workflow-run') setSeenWorkflowRun(true)
  }, [hubTab])

  const filtered = useMemo(
    () => (filter === 'all' ? entries : entries.filter((entry) => entry.kind === filter)),
    [entries, filter],
  )

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">工具 Hub</h2>
          <p className="mt-1 text-sm text-gray-500">
            插件管理（MCP / Skill / Plugin）与工作流运行入口
            {refreshing ? (
              <span className="ml-2 text-xs text-[var(--color-ink-muted)]">同步中…</span>
            ) : null}
          </p>
        </div>
        {hubTab === 'plugins' && (
          <button type="button" className="ui-btn-primary" onClick={() => setInstallOpen(true)}>
            安装插件
          </button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {(
          [
            { id: 'plugins' as const, label: '插件' },
            { id: 'workflow-run' as const, label: '工作流运行' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setHubTab(tab.id)}
            className={
              hubTab === tab.id
                ? 'rounded-full bg-[var(--color-panel-deep)] px-3 py-1 font-medium text-[var(--color-ink)]'
                : 'rounded-full px-3 py-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-panel)]'
            }
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="relative min-h-[12rem]">
        <TabPane active={hubTab === 'plugins'}>
          <div className="mb-4 flex flex-wrap gap-2 text-sm">
            {(['all', 'mcp', 'skill', 'plugin', 'hook'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setFilter(kind)}
                className={
                  filter === kind
                    ? 'rounded-full bg-[var(--color-panel-deep)] px-3 py-1 font-medium text-[var(--color-ink)]'
                    : 'rounded-full px-3 py-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-panel)]'
                }
              >
                {kind === 'all' ? '全部' : KIND_LABEL[kind]}
              </button>
            ))}
          </div>

          {err && <p className="mb-3 text-sm text-red-600">{err}</p>}

          {initialLoading && entries.length === 0 ? (
            <p className="mb-3 text-sm text-[var(--color-ink-muted)]">加载中…</p>
          ) : null}

          <ul
            className={`grid grid-cols-2 gap-3 transition-opacity duration-200 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 ${
              refreshing ? 'opacity-75' : 'opacity-100'
            }`}
          >
            {filtered.map((entry) => (
              <PluginEntryCard
                key={entry.id}
                entry={entry}
                selected={expandedId === entry.id}
                reloading={reloadingId === entry.id}
                onSelect={() =>
                  setExpandedId((currentId) => (currentId === entry.id ? null : entry.id))
                }
                onReload={() => void reloadOneEntry(entry.id)}
                onConfigure={() => setConfigEntry(entry)}
                onRemove={() => setPendingRemove(entry)}
              />
            ))}
          </ul>

          {expandedId &&
            (() => {
              const selected = filtered.find((e) => e.id === expandedId)
              if (!selected) return null
              return (
                <PluginDialog
                  size="xl"
                  title={`${selected.name} · 工具列表`}
                  onClose={() => setExpandedId(null)}
                >
                  <ToolList tools={selected.tools} />
                </PluginDialog>
              )
            })()}

          {installOpen && (
            <InstallDialog
              onClose={() => setInstallOpen(false)}
              onSaved={(id) => void afterInstall(id)}
            />
          )}
          {configEntry && (
            <ConfigDialog
              entry={configEntry}
              onClose={() => setConfigEntry(null)}
              onSaved={async () => {
                const id = configEntry.id
                setConfigEntry(null)
                await reloadOneEntry(id)
              }}
            />
          )}
          <ConfirmDialog
            open={pendingRemove != null}
            title="删除插件"
            message={pendingRemove ? `确定删除插件「${pendingRemove.name}」？` : ''}
            confirmLabel="删除"
            danger
            onCancel={() => setPendingRemove(null)}
            onConfirm={() => {
              const entry = pendingRemove
              setPendingRemove(null)
              if (!entry) return
              void (async () => {
                try {
                  await pluginHubApi.remove(entry.id)
                  setEntries((prev) => prev.filter((e) => e.id !== entry.id))
                  if (expandedId === entry.id) setExpandedId(null)
                  await refreshList()
                } catch (error) {
                  setErr(error instanceof Error ? error.message : String(error))
                }
              })()
            }}
          />
        </TabPane>

        {seenWorkflowRun ? (
          <TabPane active={hubTab === 'workflow-run'}>
            <WorkflowRunPanel />
          </TabPane>
        ) : null}
      </div>
    </div>
  )
}
