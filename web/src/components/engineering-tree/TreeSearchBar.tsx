// 工程树搜索条：快照说明模糊搜索 + DFS/BFS 遍历顺序 + 上一条/下一条。
import type { TreeSnapshotNode } from '../../stores/tree-types'
import type { TreeWalkMode } from '../../lib/tree-search'

interface Props {
  query: string
  onQuery: (q: string) => void
  mode: TreeWalkMode
  onMode: (mode: TreeWalkMode) => void
  hits: TreeSnapshotNode[]
  activeIndex: number
  onStep: (delta: number) => void
}

export function TreeSearchBar({ query, onQuery, mode, onMode, hits, activeIndex, onStep }: Props) {
  const hasQuery = query.trim().length > 0
  const label = !hasQuery ? '' : hits.length === 0 ? '无匹配' : `${activeIndex + 1}/${hits.length}`

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-line)] bg-[var(--color-panel)] px-5 py-2">
      <input
        className="ui-field min-w-48 flex-1 py-1.5 text-sm"
        placeholder="按快照说明模糊搜索…"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onStep(e.shiftKey ? -1 : 1)
          }
        }}
        aria-label="按快照说明搜索节点"
      />
      <div className="flex overflow-hidden rounded-lg border border-[var(--color-line)]">
        <button
          type="button"
          className={`px-2.5 py-1.5 text-xs ${mode === 'dfs' ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'text-[var(--color-ink-muted)]'}`}
          onClick={() => onMode('dfs')}
        >
          深度优先
        </button>
        <button
          type="button"
          className={`border-l border-[var(--color-line)] px-2.5 py-1.5 text-xs ${mode === 'bfs' ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'text-[var(--color-ink-muted)]'}`}
          onClick={() => onMode('bfs')}
        >
          广度优先
        </button>
      </div>
      {hasQuery ? (
        <>
          <span className="text-xs text-[var(--color-ink-muted)] tabular-nums">{label}</span>
          <button
            type="button"
            className="ui-btn-ghost px-2 py-1 text-xs"
            disabled={hits.length === 0}
            onClick={() => onStep(-1)}
          >
            上一条
          </button>
          <button
            type="button"
            className="ui-btn-ghost px-2 py-1 text-xs"
            disabled={hits.length === 0}
            onClick={() => onStep(1)}
          >
            下一条
          </button>
        </>
      ) : null}
    </div>
  )
}
