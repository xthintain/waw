/**
 * The graph half of the node-tree workspace.
 *
 * Rows are plain buttons in one column; the lines between them are one SVG
 * layer behind. Keeping the geometry in `lib/node-tree-layout.ts` means this
 * file only maps row indexes to pixel positions — the lane logic is tested on
 * its own, without a DOM.
 */
import type { CSSProperties } from 'react'
import {
  NODE_TREE_LANE_WIDTH,
  NODE_TREE_ROW_HEIGHT,
  type NodeTreeEdge,
  type NodeTreeRow,
  type NodeTreeSourceNode,
} from '../../lib/node-tree-layout'
import { highlightParts } from '../../lib/node-tree-search'

type CanvasProps<T extends NodeTreeSourceNode> = {
  rows: NodeTreeRow<T>[]
  edges: NodeTreeEdge[]
  laneCount: number
  selectedId: string | null
  /** Active search; rows outside `visibleIds` dim instead of disappearing. */
  query?: string
  visibleIds?: Set<string>
  /** Width of the lane gutter: every row starts after it. */
  onSelect: (nodeId: string) => void
  onActivate: (row: NodeTreeRow<T>) => void
}

export function NodeTreeCanvas<T extends NodeTreeSourceNode>({
  rows,
  edges,
  laneCount,
  selectedId,
  query = '',
  visibleIds,
  onSelect,
  onActivate,
}: CanvasProps<T>) {
  const searching = Boolean(query.trim())
  const gutter = Math.max(1, laneCount) * NODE_TREE_LANE_WIDTH + 10
  const height = Math.max(NODE_TREE_ROW_HEIGHT, rows.length * NODE_TREE_ROW_HEIGHT)
  const rowIndex = new Map(rows.map((row) => [row.node.id, row.index]))

  return (
    <div
      className="nodetree-canvas"
      style={{ '--nodetree-gutter': `${gutter}px` } as CSSProperties}
    >
      {rows.length === 0 ? (
        <p className="nodetree-empty">还没有快照。</p>
      ) : (
        <div className="nodetree-stack" style={{ height }}>
          <svg
            className="nodetree-edges"
            width={gutter}
            height={height}
            aria-hidden
            focusable="false"
          >
            {edges.map((edge) => {
              const from = rowIndex.get(edge.from)
              const to = rowIndex.get(edge.to)
              if (from === undefined || to === undefined) return null
              const x1 = edge.fromLane * NODE_TREE_LANE_WIDTH + NODE_TREE_LANE_WIDTH / 2
              const x2 = edge.toLane * NODE_TREE_LANE_WIDTH + NODE_TREE_LANE_WIDTH / 2
              const y1 = from * NODE_TREE_ROW_HEIGHT + NODE_TREE_ROW_HEIGHT / 2
              const y2 = to * NODE_TREE_ROW_HEIGHT + NODE_TREE_ROW_HEIGHT / 2
              return (
                <path
                  key={`${edge.from}-${edge.to}`}
                  className={`nodetree-edge ${edge.kind}`}
                  d={`M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`}
                />
              )
            })}
          </svg>
          <ul className="nodetree-rows" role="presentation">
            {rows.map((row) => {
              const laneX = row.lane * NODE_TREE_LANE_WIDTH + NODE_TREE_LANE_WIDTH / 2
              return (
                <li key={row.node.id} style={{ top: row.index * NODE_TREE_ROW_HEIGHT }}>
                  <button
                    type="button"
                    role="treeitem"
                    aria-selected={selectedId === row.node.id}
                    aria-current={row.isHead ? 'true' : undefined}
                    className={[
                      'nodetree-row',
                      selectedId === row.node.id ? 'selected' : '',
                      row.isHead ? 'head' : '',
                      searching && visibleIds && !visibleIds.has(row.node.id) ? 'dim' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => onSelect(row.node.id)}
                    onDoubleClick={() => onActivate(row)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        onActivate(row)
                      }
                    }}
                  >
                    <span
                      className={[
                        'nodetree-dot',
                        row.isHead ? 'head' : '',
                        row.isFork ? 'fork' : '',
                        row.isMerge ? 'merge' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{ left: laneX }}
                      aria-hidden
                    />
                    <span className="nodetree-gap" aria-hidden />
                    <span className="nodetree-label">
                      <span className="nodetree-seq">#{row.node.seq}</span>
                      <span className="nodetree-message" title={row.node.message}>
                        {searching
                          ? highlightParts(row.node.message, query).map((part, index) =>
                              part.hit ? <mark key={index}>{part.text}</mark> : part.text,
                            )
                          : row.node.message}
                      </span>
                      {row.isMerge ? <span className="nodetree-merge-tag">合并</span> : null}
                      {row.isFork ? (
                        <span className="nodetree-branch" title={`分支 ${row.node.branch}`}>
                          {row.node.branch}
                        </span>
                      ) : null}
                      {row.isHead ? <span className="nodetree-head-tag">当前</span> : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
