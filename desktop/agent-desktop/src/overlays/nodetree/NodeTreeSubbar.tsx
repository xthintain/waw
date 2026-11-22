/**
 * Branch chips and node search, directly above the graph.
 *
 * A chip jumps to that branch's newest node — the graph does the highlighting,
 * this bar only says which branch the reader asked for. Search never filters
 * rows out (the geometry would jump); it dims what does not match and marks the
 * literal hit in each message.
 */
import type { RefObject } from 'react'
import { Icon } from '../../components/ui/Icon'

export type BranchChip = {
  branch: string
  count: number
  active: boolean
}

type SubbarProps = {
  chips: BranchChip[]
  query: string
  hits: number
  total: number
  searchRef: RefObject<HTMLInputElement>
  conflict: { count: number } | null
  onQuery: (value: string) => void
  onBranch: (branch: string) => void
}

export function NodeTreeSubbar({
  chips,
  query,
  hits,
  total,
  searchRef,
  conflict,
  onQuery,
  onBranch,
}: SubbarProps) {
  return (
    <div className="nodetree-subbar">
      <div className="nodetree-chips" role="group" aria-label="分支">
        {chips.map((chip) => (
          <button
            key={chip.branch}
            type="button"
            className="nodetree-bchip"
            data-on={chip.active ? 'true' : undefined}
            onClick={() => onBranch(chip.branch)}
          >
            <i aria-hidden />
            <span className="nodetree-bchip-name">{chip.branch}</span>
            <em>{chip.count}</em>
          </button>
        ))}
      </div>
      {conflict ? (
        <span className="nodetree-conflict-chip" role="status">
          冲突 {conflict.count}
        </span>
      ) : null}
      <label className="nodetree-search">
        <Icon name="search" size={13} />
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder="搜索节点"
          aria-label="搜索节点"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              onQuery('')
            }
          }}
        />
        {query.trim() ? (
          <span className="nodetree-hits">
            {hits} / {total}
          </span>
        ) : (
          <kbd>/</kbd>
        )}
      </label>
    </div>
  )
}
