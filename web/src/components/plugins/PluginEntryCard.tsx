import type { McpHubConfig, PluginHubEntry, SkillHubConfig } from '@waw/shared-types'
import { KIND_LABEL, KIND_META, kindIcon } from './pluginConstants'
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
  const skillConfig = entry.kind === 'skill' ? (entry.config as SkillHubConfig) : null
  const anySkills = (entry.config as SkillHubConfig | undefined)?.skills
  const githubRepo = (entry.config as { githubRepo?: string }).githubRepo
  const clawhubRef = (entry.config as { clawhubRef?: string }).clawhubRef
  const clawhubUrl = (entry.config as { clawhubUrl?: string }).clawhubUrl
  // 宿主目录书：config 含 root + skills（skill 或 plugin 均可能为书）
  const isBook = Boolean(anySkills && anySkills.length > 0)
  const meta = KIND_META[entry.kind]
  const icon = kindIcon(entry.kind, isBook)

  return (
    <li
      className={[
        `ui-card relative flex aspect-square flex-col overflow-hidden p-0 transition-[opacity,box-shadow,transform] duration-200 ${meta.bar}`,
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
          <span
            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${meta.badge}`}
          >
            <span aria-hidden>{icon}</span>
            {isBook ? 'Skill 书' : KIND_LABEL[entry.kind]}
          </span>
          {reloading ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
              <span className="inline-block h-2 w-2 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
              加载中
            </span>
          ) : (
            <StatusBadge status={entry.status} message={entry.statusMessage} kind={entry.kind} />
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
          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--color-ink-muted)]">
            {entry.description || meta.trait}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
            <span className={`rounded px-1 py-0.5 ${meta.badge}`}>{meta.trait}</span>
            {mcpConfig?.command && (
              <span className="truncate rounded bg-[var(--color-panel-deep)] px-1 py-0.5 text-[var(--color-ink-muted)]">
                {mcpConfig.command}
              </span>
            )}
            {isBook && (
              <span className="rounded bg-[var(--color-panel-deep)] px-1 py-0.5 text-[var(--color-ink-muted)]">
                📚 {skillConfig?.root}
              </span>
            )}
            {!isBook && githubRepo && (
              <span
                className="truncate rounded bg-[var(--color-panel-deep)] px-1 py-0.5 text-[var(--color-ink-muted)]"
                title={`https://github.com/${githubRepo}`}
              >
                ⌥ {githubRepo}
              </span>
            )}
            {!isBook && clawhubRef && (
              <span
                className="truncate rounded bg-[var(--color-panel-deep)] px-1 py-0.5 text-[var(--color-ink-muted)]"
                title={
                  clawhubUrl ??
                  `https://clawhub.ai/${clawhubRef.split('/')[0]}/skills/${clawhubRef.split('/')[1]}`
                }
              >
                ◎ {clawhubRef}
              </span>
            )}
          </div>
        </div>

        <div className="mt-auto pt-1 text-[10px] text-[var(--color-ink-muted)]">
          <div className="font-medium text-[var(--color-ink)]">
            {entry.kind === 'hook'
              ? '始终启用'
              : isBook
                ? `${anySkills?.length ?? 0} 个子 skill`
                : `${entry.toolCount} 个工具`}
          </div>
          <div className="text-[10px] text-[var(--color-ink-muted)]">{meta.loadHint}</div>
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
