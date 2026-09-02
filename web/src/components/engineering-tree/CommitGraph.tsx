// CommitGraph：GitKraken 风格竖排 commit 树图形 UI（纯 SVG + DOM，无第三方依赖）。
// 采用「行式渲染」：每行 = flex 行，左侧固定宽 lane 区用内联 SVG 画竖线/圆点/连线，
// 右侧放 commit 信息。无绝对定位、无负 margin，任意视口不溢出。
import { useMemo } from 'react'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { graphWidth, laneX, layoutCommitGraph } from '../../lib/commit-graph-layout'

const ROW_H = 52 // 每行高度
const DOT_R = 7
const BRANCH_COLORS = [
  '#e0662e',
  '#2e86de',
  '#27ae60',
  '#8e44ad',
  '#d35400',
  '#16a085',
  '#c0392b',
  '#2980b9',
  '#f39c12',
  '#7f8c8d',
]

interface Props {
  nodes: TreeSnapshotNode[]
  selectedId: string | null
  currentCheckoutId: string | null
  onSelect: (id: string) => void
  onSwitch: (id: string) => void
}

export function CommitGraph({ nodes, selectedId, currentCheckoutId, onSelect, onSwitch }: Props) {
  const rows = useMemo(() => {
    const graphNodes = nodes.map((n) => ({ id: n.id, parentId: n.parentId }))
    return layoutCommitGraph(graphNodes)
  }, [nodes])

  // 左侧 lane 区总宽度（含留白）；多分支分叉时自动变宽
  const laneAreaWidth = useMemo(() => graphWidth(rows) + 24, [rows])
  const colorOf = (lane: number): string => BRANCH_COLORS[lane % BRANCH_COLORS.length] ?? '#888'

  return (
    <div className="min-w-0 flex-1 overflow-auto rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)]">
      <div className="inline-block min-w-full align-top">
        {rows.map((row) => {
          const x = laneX(row.lane)
          const c = colorOf(row.lane)
          const n = nodes.find((node) => node.id === row.nodeId)
          if (!n) return null
          const isSel = row.nodeId === selectedId
          const isHead = row.nodeId === currentCheckoutId

          return (
            <div key={row.nodeId} className="flex items-stretch">
              {/* lane 区：内联 SVG 画贯穿竖线 + 节点连线 + 圆点 */}
              <svg
                width={laneAreaWidth}
                height={ROW_H}
                viewBox={`0 0 ${laneAreaWidth} ${ROW_H}`}
                className="block shrink-0"
                role="img"
                aria-label={`commit ${n.seq}`}
              >
                {/* 贯穿竖线（顶到底，相邻行无缝拼接） */}
                {row.activeLanes.map((l) => {
                  const lx = laneX(l)
                  return (
                    <line
                      key={`v-${row.nodeId}-${l}`}
                      x1={lx}
                      y1={0}
                      x2={lx}
                      y2={ROW_H}
                      stroke={colorOf(l)}
                      strokeWidth={2}
                      strokeOpacity={0.55}
                    />
                  )
                })}
                {/* 到父节点的连线（斜线或竖线） */}
                {row.parentLane != null && row.parentLane !== row.lane ? (
                  <path
                    d={`M ${x} ${DOT_R} C ${x} ${ROW_H / 2}, ${laneX(row.parentLane)} ${ROW_H / 2}, ${laneX(row.parentLane)} ${ROW_H - DOT_R}`}
                    fill="none"
                    stroke={c}
                    strokeWidth={2}
                    strokeOpacity={0.85}
                  />
                ) : row.parentLane != null ? (
                  <line x1={x} y1={DOT_R} x2={x} y2={ROW_H - DOT_R} stroke={c} strokeWidth={2} />
                ) : null}
                {/* 节点圆点 */}
                <g className="cursor-pointer" onClick={() => onSelect(row.nodeId)}>
                  {isSel ? (
                    <circle
                      cx={x}
                      cy={0}
                      r={DOT_R + 3}
                      fill="none"
                      stroke="var(--color-accent)"
                      strokeWidth={2}
                    />
                  ) : null}
                  {isHead ? (
                    <circle
                      cx={x}
                      cy={0}
                      r={DOT_R + 2}
                      fill="var(--color-ok)"
                      stroke="#fff"
                      strokeWidth={1.5}
                    />
                  ) : (
                    <circle
                      cx={x}
                      cy={0}
                      r={DOT_R}
                      fill={colorOf(row.lane)}
                      stroke="#fff"
                      strokeWidth={1.5}
                    />
                  )}
                  <title>{`#${n.seq} ${n.message}`}</title>
                </g>
              </svg>

              {/* commit 信息行（普通文档流；div role=button 避免 button 嵌套 button 非法） */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => onSelect(row.nodeId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect(row.nodeId)
                  }
                }}
                className={[
                  'flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 text-left transition',
                  isSel ? 'bg-[var(--color-accent)]/10' : 'hover:bg-[var(--color-surface)]/60',
                ].join(' ')}
              >
                <span className="min-w-0 flex-1 truncate text-sm text-[var(--color-ink)]">
                  {n.message}
                </span>
                {isHead ? (
                  <span className="shrink-0 rounded-full bg-[var(--color-ok)]/15 px-2 py-0.5 text-[10px] text-[var(--color-ok)]">
                    HEAD
                  </span>
                ) : null}
                <code className="shrink-0 font-mono text-[11px] text-[var(--color-ink-muted)]">
                  {n.id.replace(/^sha256:/, '').slice(0, 8)}
                </code>
                <span className="shrink-0 text-[11px] text-[var(--color-ink-muted)]">
                  {n.timeLabel}
                </span>
                {isSel && !isHead ? (
                  <button
                    type="button"
                    className="shrink-0 rounded-md border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/10 px-2 py-0.5 text-[11px] text-[var(--color-accent)] hover:bg-[var(--color-accent)]/20"
                    onClick={(e) => {
                      e.stopPropagation()
                      onSwitch(row.nodeId)
                    }}
                  >
                    切换
                  </button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
