// 左侧居中：最近若干 git commit 的竖向工作树（Gemini 时间线气质）。
import { useMemo } from 'react'
import { layoutCommitGraph } from '../../lib/commit-graph-layout'
import { recentCommitWindow, windowParentId } from '../../lib/recent-commits'
import type { TreeSnapshotNode } from '../../stores/tree-types'

const ROW_H = 72
const LANE_W = 22
const DOT = 7
const LEFT = 28

interface Props {
  nodes: TreeSnapshotNode[]
  selectedId: string | null
  currentCheckoutId: string | null
  disabled?: boolean
  onSelect: (id: string) => void
}

export function RecentCommitRail({
  nodes,
  selectedId,
  currentCheckoutId,
  disabled,
  onSelect,
}: Props) {
  const recent = useMemo(() => recentCommitWindow(nodes), [nodes])
  const inWindow = useMemo(() => new Set(recent.map((n) => n.id)), [recent])
  const chronological = useMemo(
    () => [...recent].sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0) || a.seq - b.seq),
    [recent],
  )
  const graph = useMemo(
    () =>
      layoutCommitGraph(
        chronological.map((n) => ({
          id: n.id,
          parentId: windowParentId(n, inWindow),
        })),
      ),
    [chronological, inWindow],
  )
  const byId = useMemo(() => new Map(recent.map((n) => [n.id, n])), [recent])
  const newestFirst = useMemo(() => [...graph].reverse(), [graph])
  const lanes = Math.max(1, ...graph.map((r) => r.lane + 1), 1)
  const svgW = LEFT + lanes * LANE_W + 8
  const svgH = Math.max(newestFirst.length * ROW_H, ROW_H)

  return (
    <div className="gemini-rail" aria-label="最近提交工作树">
      <p className="gemini-rail__kicker">Recent commits</p>
      {newestFirst.length === 0 ? (
        <p className="gemini-rail__empty">还没有快照。右侧说明写好后即可创建。</p>
      ) : (
        <div className="gemini-rail__stage">
          <svg
            className="gemini-rail__svg"
            width={svgW}
            height={svgH}
            viewBox={`0 0 ${svgW} ${svgH}`}
            aria-hidden
          >
            <defs>
              <linearGradient id="gemini-commit-stroke" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#4285f4" />
                <stop offset="35%" stopColor="#a142f4" />
                <stop offset="70%" stopColor="#f691ea" />
                <stop offset="100%" stopColor="#ee675c" />
              </linearGradient>
            </defs>
            {newestFirst.map((row, index) => {
              const cur = byId.get(row.nodeId)
              if (!cur?.parentId) return null
              const parentRow = newestFirst.find((r) => r.nodeId === cur.parentId)
              if (!parentRow) return null
              const y = index * ROW_H + ROW_H / 2
              const x = LEFT + row.lane * LANE_W
              const py = newestFirst.indexOf(parentRow) * ROW_H + ROW_H / 2
              const px = LEFT + parentRow.lane * LANE_W
              return (
                <path
                  key={`${row.nodeId}-edge`}
                  d={`M ${x} ${y} C ${x} ${(y + py) / 2}, ${px} ${(y + py) / 2}, ${px} ${py}`}
                  fill="none"
                  stroke="url(#gemini-commit-stroke)"
                  strokeWidth="1.75"
                  strokeOpacity={0.85}
                />
              )
            })}
            {newestFirst.map((row, index) => {
              const n = byId.get(row.nodeId)
              if (!n) return null
              const y = index * ROW_H + ROW_H / 2
              const x = LEFT + row.lane * LANE_W
              const selected = n.id === selectedId
              const head = n.id === currentCheckoutId
              return (
                <g key={row.nodeId}>
                  {selected ? (
                    <circle cx={x} cy={y} r={DOT + 8} fill="#a142f4" opacity={0.16} />
                  ) : null}
                  {head ? (
                    <circle
                      cx={x}
                      cy={y}
                      r={DOT + 4.5}
                      fill="none"
                      stroke="#34a853"
                      strokeWidth={1.6}
                    />
                  ) : null}
                  <circle cx={x} cy={y} r={DOT} fill="url(#gemini-commit-stroke)" />
                </g>
              )
            })}
          </svg>
          <ol className="gemini-rail__list">
            {newestFirst.map((row, index) => {
              const n = byId.get(row.nodeId)
              if (!n) return null
              return (
                <li
                  key={n.id}
                  className="gemini-rail__item"
                  style={{ animationDelay: `${index * 60}ms` }}
                >
                  <button
                    type="button"
                    className="gemini-rail__btn"
                    data-selected={n.id === selectedId}
                    data-head={n.id === currentCheckoutId}
                    disabled={disabled}
                    onClick={() => onSelect(n.id)}
                  >
                    <span className="gemini-rail__msg">{n.message}</span>
                    <span className="gemini-rail__meta">
                      {n.timeLabel}
                      <span className="gemini-rail__hash">
                        {n.id.replace(/^sha256:|^git:/, '').slice(0, 7)}
                      </span>
                      {n.id === currentCheckoutId ? (
                        <span className="gemini-rail__head">HEAD</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        </div>
      )}
    </div>
  )
}
