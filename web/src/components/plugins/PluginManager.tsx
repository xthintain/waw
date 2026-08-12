// 插件市场 · 插件管理器 Hub：插件工具 + 工作流运行。
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PluginHubEntry } from '@waw/shared-types'
import { pluginHubApi } from '../../services/api'
import { ConfigDialog } from './ConfigDialog'
import { InstallDialog } from './InstallDialog'
import { PluginEntryCard } from './PluginEntryCard'
import { type FilterKind, KIND_LABEL } from './pluginConstants'
import { handleRemove } from './pluginUtils'
import { WorkflowRunPanel } from './WorkflowRunPanel'

type HubTab = 'plugins' | 'workflow-run'

export function PluginManager() {
  const [hubTab, setHubTab] = useState<HubTab>('plugins')
  const [entries, setEntries] = useState<PluginHubEntry[]>([])
  const [filter, setFilter] = useState<FilterKind>('all')
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [installOpen, setInstallOpen] = useState(false)
  const [configEntry, setConfigEntry] = useState<PluginHubEntry | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [reloadingId, setReloadingId] = useState<string | null>(null)

  const refreshList = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      setEntries(await pluginHubApi.list())
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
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
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error))
      try {
        setEntries(await pluginHubApi.list())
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
    if (hubTab === 'plugins') void refreshList()
  }, [hubTab, refreshList])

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
          </p>
        </div>
        {hubTab === 'plugins' && (
          <button
            type="button"
            className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white"
            onClick={() => setInstallOpen(true)}
          >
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
                ? 'rounded-full bg-gray-200 px-3 py-1 font-medium'
                : 'rounded-full px-3 py-1 text-gray-600 hover:bg-gray-100'
            }
          >
            {tab.label}
          </button>
        ))}
      </div>

      {hubTab === 'workflow-run' ? (
        <WorkflowRunPanel />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-2 text-sm">
            {(['all', 'mcp', 'skill', 'plugin'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setFilter(kind)}
                className={
                  filter === kind
                    ? 'rounded-full bg-gray-200 px-3 py-1 font-medium'
                    : 'rounded-full px-3 py-1 text-gray-600 hover:bg-gray-100'
                }
              >
                {kind === 'all' ? '全部' : KIND_LABEL[kind]}
              </button>
            ))}
          </div>

          {(loading || reloadingId) && (
            <p className="mb-3 text-sm text-sky-700">
              {reloadingId ? '正在重新加载插件连接…' : '加载中…'}
            </p>
          )}
          {err && <p className="mb-3 text-sm text-red-600">{err}</p>}

          <ul className="space-y-3">
            {filtered.map((entry) => (
              <PluginEntryCard
                key={entry.id}
                entry={entry}
                expanded={expandedId === entry.id}
                reloading={reloadingId === entry.id}
                onToggleTools={() =>
                  setExpandedId((currentId) => (currentId === entry.id ? null : entry.id))
                }
                onReload={() => void reloadOneEntry(entry.id)}
                onConfigure={() => setConfigEntry(entry)}
                onRemove={() => void handleRemove(entry, refreshList, setErr)}
              />
            ))}
          </ul>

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
        </>
      )}
    </div>
  )
}
