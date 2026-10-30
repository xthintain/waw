// 工程树右侧面板：搜索结果、新建快照、节点详情与同步审计。
import type { NetdiskAuditEvent } from '../../services/tree-api'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import type { TreeWalkMode } from '../../lib/tree-search'
import type { searchTree } from '../../lib/tree-search'
import { shortHash } from './tree-display'

export interface TreeRightPanelProps {
  query: string
  walkMode: TreeWalkMode
  hits: ReturnType<typeof searchTree>
  hitIndex: number
  setHitIndex: (index: number) => void
  onPickNode: (id: string) => void
  willFork: boolean
  message: string
  setMessage: (value: string) => void
  restoring: boolean
  busy: boolean
  onSnapshot: () => Promise<void>
  selected: TreeSnapshotNode | null
  auditBusy: boolean
  onLoadSyncAudit: (nodeId: string) => Promise<void>
  auditEvents: NetdiskAuditEvent[] | null
  currentCheckoutId: string | null
  onEnterConversation: () => Promise<void>
}

export function TreeRightPanel({
  query,
  walkMode,
  hits,
  hitIndex,
  setHitIndex,
  onPickNode,
  willFork,
  message,
  setMessage,
  restoring,
  busy,
  onSnapshot,
  selected,
  auditBusy,
  onLoadSyncAudit,
  auditEvents,
  currentCheckoutId,
  onEnterConversation,
}: TreeRightPanelProps) {
  return (
    <aside className="gemini-tree__right w-80 shrink-0">
      {query.trim() ? (
        <div className="gemini-tree__card">
          <p className="text-xs font-medium text-[var(--color-accent)]">
            {walkMode === 'dfs' ? '深度优先' : '广度优先'} · 匹配结果
          </p>
          {hits.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--color-ink-muted)]">没有匹配的快照说明</p>
          ) : (
            <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">
              {hits.map((h, i) => (
                <li key={h.id}>
                  <button
                    type="button"
                    className={`w-full rounded-lg px-2 py-1.5 text-left text-sm ${
                      i === hitIndex
                        ? 'bg-[var(--color-accent-soft)]'
                        : 'hover:bg-[var(--color-surface)]'
                    }`}
                    onClick={() => {
                      setHitIndex(i)
                      onPickNode(h.id)
                    }}
                  >
                    <span className="text-[11px] text-[var(--color-ink-muted)]">#{h.seq}</span>
                    <span className="mt-0.5 block truncate">{h.message}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="gemini-tree__card">
        <p className="text-xs font-medium text-[var(--color-accent)]">新建快照</p>
        {willFork ? (
          <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
            当前不在最新节点，提交将从选中点分叉。
          </p>
        ) : null}
        <input
          className="ui-field mt-2 w-full text-sm"
          placeholder="快照说明（commit message）"
          value={message}
          disabled={restoring || busy}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && message.trim()) void onSnapshot()
          }}
        />
        <button
          type="button"
          className="ui-btn-primary mt-2 w-full text-sm"
          disabled={restoring || busy || !message.trim()}
          onClick={() => void onSnapshot()}
        >
          新建快照
        </button>
      </div>

      <div className="gemini-tree__card">
        <p className="text-xs font-medium text-[var(--color-accent)]">节点详情</p>
        {selected ? (
          <div className="mt-2 space-y-1.5 text-sm">
            <div className="flex justify-between gap-2">
              <span className="text-[var(--color-ink-muted)]">编号</span>
              <span>#{selected.seq}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--color-ink-muted)]">分支</span>
              <span>{selected.branch}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--color-ink-muted)]">时间</span>
              <span>{selected.timeLabel}</span>
            </div>
            <div className="break-all font-mono text-xs text-[var(--color-ink-muted)]">
              {selected.id}
            </div>
            <p className="mt-1">{selected.message}</p>
            <div className="mt-3 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] p-3 text-xs text-[var(--color-ink-muted)]">
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium text-[var(--color-ink)]">网盘同步审计</p>
                <button
                  type="button"
                  className="ui-btn-ghost text-xs"
                  disabled={auditBusy}
                  onClick={() => void onLoadSyncAudit(selected.id)}
                >
                  {auditBusy ? '读取中…' : '刷新同步审计'}
                </button>
              </div>
              {auditEvents ? (
                auditEvents.length === 0 ? (
                  <p className="mt-2">该节点尚无持久化同步审计记录。</p>
                ) : (
                  <ol className="mt-2 max-h-44 space-y-1 overflow-auto font-mono text-[11px]">
                    {auditEvents.map((event, index) => (
                      <li key={`${event.timeMs}-${event.stage}-${index}`}>
                        {new Date(event.timeMs).toLocaleTimeString()} · {event.stage} ·{' '}
                        {event.outcome}
                        {event.objectId ? ` · ${shortHash(event.objectId)}` : ''}
                        {event.diagnostic?.errorCode
                          ? ` · ${event.diagnostic.errorKind ?? 'error'} ${event.diagnostic.errorCode}`
                          : ''}
                      </li>
                    ))}
                  </ol>
                )
              ) : (
                <p className="mt-2">选中节点后会自动加载该提交的同步阶段。</p>
              )}
            </div>
            {selected.id === currentCheckoutId ? (
              <p className="mt-2 rounded-lg bg-[var(--color-ok-soft)] px-2 py-1 text-xs text-[var(--color-ok)]">
                当前 HEAD
              </p>
            ) : (
              <p className="mt-2 text-xs text-[var(--color-ink-muted)]">
                进入对话时会先回溯到此节点。
              </p>
            )}
            <button
              type="button"
              className="ui-btn-primary mt-2 w-full text-sm"
              disabled={restoring || busy}
              onClick={() => void onEnterConversation()}
            >
              选择节点进入此对话
            </button>
          </div>
        ) : (
          <p className="mt-2 text-sm text-[var(--color-ink-muted)]">点击左侧节点查看</p>
        )}
      </div>
    </aside>
  )
}
