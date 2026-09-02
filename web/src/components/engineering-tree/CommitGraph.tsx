// CommitGraph：GitKraken 风格竖排 commit 树图形 UI（纯 SVG + DOM，无第三方依赖）。
// 左侧为 lane 分支线 + 节点圆点；右侧为 commit 信息卡片。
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

  const width = useMemo(() => graphWidth(rows) + 24, [rows])
  const height = Math.max(rows.length * ROW_H, 120)
  const colorOf = (lane: number): string => BRANCH_COLORS[lane % BRANCH_COLORS.length] ?? '#888'

  return (
    <div className="min-w-0 flex-1 overflow-auto rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)]">
      <svg
        width={width}
        height={height}
        className="block"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="commit 树"
      >
        {/* 分支 lane 竖线 + 节点连线（从新到旧） */}
        {rows.map((row, i) => {
          const y = i * ROW_H
          const x = laneX(row.lane)
          const c = colorOf(row.lane)
          return (
            <g key={`conn-${row.nodeId}`}>
              {/* 贯穿竖线（该行活跃 lane） */}
              {row.activeLanes.map((l) => {
                const lx = laneX(l)
                return (
                  <line
                    key={`v-${row.nodeId}-${l}`}
                    x1={lx}
                    y1={y}
                    x2={lx}
                    y2={y + ROW_H}
                    stroke={colorOf(l)}
                    strokeWidth={2}
                    strokeOpacity={0.55}
                  />
                )
              })}
              {/* 到父节点的连线（斜线或竖线） */}
              {row.parentLane != null && row.parentLane !== row.lane ? (
                <path
                  d={`M ${x} ${y + DOT_R} C ${x} ${y + ROW_H / 2}, ${laneX(row.parentLane)} ${y + ROW_H / 2}, ${laneX(row.parentLane)} ${y + ROW_H - DOT_R}`}
                  fill="none"
                  stroke={c}
                  strokeWidth={2}
                  strokeOpacity={0.85}
                />
              ) : row.parentLane != null ? (
                <line
                  x1={x}
                  y1={y + DOT_R}
                  x2={x}
                  y2={y + ROW_H - DOT_R}
                  stroke={c}
                  strokeWidth={2}
                />
              ) : null}
            </g>
          )
        })}

        {/* 节点圆点 */}
        {rows.map((row, i) => {
          const y = i * ROW_H
          const x = laneX(row.lane)
          const n = nodes.find((x) => x.id === row.nodeId)
          const isSel = row.nodeId === selectedId
          const isHead = row.nodeId === currentCheckoutId
          return (
            <g
              key={`dot-${row.nodeId}`}
              className="cursor-pointer"
              onClick={() => onSelect(row.nodeId)}
            >
              {isSel ? (
                <circle
                  cx={x}
                  cy={y}
                  r={DOT_R + 3}
                  fill="none"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                />
              ) : null}
              {isHead ? (
                <circle
                  cx={x}
                  cy={y}
                  r={DOT_R + 2}
                  fill="var(--color-ok)"
                  stroke="#fff"
                  strokeWidth={1.5}
                />
              ) : (
                <circle
                  cx={x}
                  cy={y}
                  r={DOT_R}
                  fill={colorOf(row.lane)}
                  stroke="#fff"
                  strokeWidth={1.5}
                />
              )}
              {n ? (
                <title>
                  #{n.seq} {n.message}
                </title>
              ) : null}
            </g>
          )
        })}
      </svg>

      {/* 右侧 commit 信息（DOM 覆盖，便于点击/滚动） */}
      <div className="relative -mt-[100%]" style={{ paddingLeft: width }}>
        {rows.map((row, i) => {
          const n = nodes.find((x) => x.id === row.nodeId)
          if (!n) return null
          const y = i * ROW_H
          const isSel = row.nodeId === selectedId
          const isHead = row.nodeId === currentCheckoutId
          return (
            <button
              key={row.nodeId}
              type="button"
              onClick={() => onSelect(row.nodeId)}
              className={[
                'absolute left-0 right-0 flex items-center gap-2 rounded-lg px-2 text-left transition',
                isSel ? 'bg-[var(--color-accent)]/10' : 'hover:bg-[var(--color-surface)]/60',
              ].join(' ')}
              style={{ top: y, height: ROW_H }}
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
            </button>
          )
        })}
      </div>
    </div>
  )
}
