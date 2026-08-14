import type { McpHubConfig, PluginHubEntry } from '@waw/shared-types'
import { KIND_LABEL } from './pluginConstants'
import { StatusBadge } from './StatusBadge'
import { formatTime } from './pluginUtils'

interface PluginEntryCardProps {
  entry: PluginHubEntry
  selected: boolean
  reloading: boolean
  onSelect: () => void
  onReload: () => void
  onConfigure: () => void
  onRemove: () => void
}

export function PluginEntryCard({
  entry,
  selected,
  reloading,
  onSelect,
  onReload,
  onConfigure,
  onRemove,
}: PluginEntryCardProps) {
  const mcpConfig = entry.kind === 'mcp' ? (entry.config as McpHubConfig) : null

  return (
    <li
      className={[
        'ui-card relative flex aspect-square flex-col overflow-hidden p-0 transition-[opacity,box-shadow,transform] duration-200',
        selected ? 'ring-2 ring-[var(--color-accent)]' : '',
        reloading ? 'border-amber-300 bg-amber-50/50 ring-1 ring-amber-200' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <button
        type="button"
        className="flex min-h-0 flex-1 flex-col items-stretch gap-2 p-3.5 text-left hover:bg-[var(--color-panel)]/40"
        onClick={onSelect}
        aria-pressed={selected}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-md bg-[var(--color-panel-deep)] px-1.5 py-0.5 text-[10px] text-[var(--color-ink-muted)]">
            {KIND_LABEL[entry.kind]}
          </span>
          {reloading ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
              <span className="inline-block h-2 w-2 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
              加载中
            </span>
          ) : (
            <StatusBadge status={entry.status} message={entry.statusMessage} />
          )}
          {entry.readonly && <span className="text-[10px] text-gray-400">只读</span>}
        </div>

        <div className="min-w-0">
          <div
            className="truncate text-sm font-semibold text-[var(--color-ink)]"
            title={entry.name}
          >
            {entry.name}
          </div>
          <p className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-[var(--color-ink-muted)]">
            {entry.description ||
              (mcpConfig?.packageRef
                ? `${mcpConfig.installSource ?? 'npm'} · ${mcpConfig.packageRef}`
                : '无描述')}
          </p>
        </div>

        <div className="mt-auto pt-1 text-[10px] text-[var(--color-ink-muted)]">
          <div className="font-medium text-[var(--color-ink)]">{entry.toolCount} 个工具</div>
          <div className="truncate" title={formatTime(entry.updatedAt)}>
            {formatTime(entry.updatedAt)}
          </div>
        </div>
      </button>

      <div className="flex shrink-0 flex-wrap gap-1 border-t border-[var(--color-line)] bg-[var(--color-panel)]/50 px-2 py-1.5">
        <button
          type="button"
          disabled={reloading}
          aria-busy={reloading}
          className="ui-btn-ghost !px-2 !py-1 text-[11px]"
          onClick={(e) => {
            e.stopPropagation()
            onReload()
          }}
        >
          {reloading ? '…' : '重载'}
        </button>
        {!entry.readonly && (
          <>
            <button
              type="button"
              disabled={reloading}
              className="ui-btn-ghost !px-2 !py-1 text-[11px]"
              onClick={(e) => {
                e.stopPropagation()
                onConfigure()
              }}
            >
              配置
            </button>
            <button
              type="button"
              disabled={reloading}
              className="ui-btn-danger !px-2 !py-1 text-[11px]"
              onClick={(e) => {
                e.stopPropagation()
                onRemove()
              }}
            >
              删除
            </button>
          </>
        )}
      </div>
    </li>
  )
}
