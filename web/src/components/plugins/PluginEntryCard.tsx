import type { McpHubConfig, PluginHubEntry } from '@waw/shared-types'
import { KIND_LABEL } from './pluginConstants'
import { StatusBadge } from './StatusBadge'
import { ToolList } from './ToolList'
import { formatTime } from './pluginUtils'

interface PluginEntryCardProps {
  entry: PluginHubEntry
  expanded: boolean
  reloading: boolean
  onToggleTools: () => void
  onReload: () => void
  onConfigure: () => void
  onRemove: () => void
}

export function PluginEntryCard({
  entry,
  expanded,
  reloading,
  onToggleTools,
  onReload,
  onConfigure,
  onRemove,
}: PluginEntryCardProps) {
  const mcpConfig = entry.kind === 'mcp' ? (entry.config as McpHubConfig) : null

  return (
    <li
      className={
        reloading
          ? 'rounded border border-sky-400 bg-sky-50/60 p-4 ring-1 ring-sky-200'
          : 'rounded border border-gray-200 p-4'
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{entry.name}</span>
            <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
              {KIND_LABEL[entry.kind]}
            </span>
            {reloading ? (
              <span className="inline-flex items-center gap-1 rounded bg-sky-100 px-2 py-0.5 text-xs text-sky-800">
                <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
                重新加载中
              </span>
            ) : (
              <StatusBadge status={entry.status} message={entry.statusMessage} />
            )}
            {entry.readonly && <span className="text-xs text-gray-400">只读</span>}
          </div>
          {entry.description && <p className="mt-1 text-sm text-gray-600">{entry.description}</p>}
          {mcpConfig?.installSource && (
            <p className="mt-1 text-xs text-gray-500">
              安装来源：{mcpConfig.installSource}
              {mcpConfig.packageRef ? ` · ${mcpConfig.packageRef}` : ''}
            </p>
          )}
          <p className="mt-1 text-xs text-gray-400">
            {entry.toolCount} 个工具 · 更新于 {formatTime(entry.updatedAt)}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            className="rounded border px-2 py-1 text-sm hover:bg-gray-50"
            onClick={onToggleTools}
          >
            {expanded ? '收起工具' : '工具信息'}
          </button>
          <button
            type="button"
            disabled={reloading}
            aria-busy={reloading}
            className={
              reloading
                ? 'inline-flex items-center gap-1.5 rounded border border-sky-300 bg-sky-100 px-2 py-1 text-sm text-sky-800 disabled:opacity-100'
                : 'rounded border px-2 py-1 text-sm hover:bg-gray-50 disabled:opacity-50'
            }
            onClick={onReload}
          >
            {reloading ? (
              <>
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-sky-600 border-t-transparent" />
                加载中
              </>
            ) : (
              '重新加载'
            )}
          </button>
          {!entry.readonly && (
            <>
              <button
                type="button"
                disabled={reloading}
                className="rounded border px-2 py-1 text-sm hover:bg-gray-50 disabled:opacity-50"
                onClick={onConfigure}
              >
                配置
              </button>
              <button
                type="button"
                disabled={reloading}
                className="rounded border border-red-200 px-2 py-1 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                onClick={onRemove}
              >
                删除
              </button>
            </>
          )}
        </div>
      </div>
      {expanded && <ToolList tools={entry.tools} />}
    </li>
  )
}
