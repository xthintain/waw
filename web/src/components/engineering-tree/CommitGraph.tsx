// CommitGraph：worktree 画布（纯 SVG，无第三方依赖）。
// 节点：分层圆点（光晕 / 本体 / 高光），HEAD 用外环而不是改色；选中用软光晕。
// 连线：圆角三次贝塞尔，低饱和分支色。画布上不放分支名芯片。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { layoutCommitTree } from '../../lib/commit-graph-layout'

const DOT_R = 7
const HIT_R = 16
const GRID = 28
const MIN_ZOOM = 0.2
const MAX_ZOOM = 4
const PAD_FACTOR = 1.2

/** 贴合砂纸底的低饱和分支色（主分支优先落到铜橙） */
const BRANCH_COLORS = [
  '#c45c26',
  '#3d6b8a',
  '#6b5c8a',
  '#4d7a5a',
  '#a3533a',
  '#5a7380',
  '#8a6a3d',
  '#5c6b8a',
]

interface Props {
  nodes: TreeSnapshotNode[]
  selectedId: string | null
  currentCheckoutId: string | null
  matchIds?: readonly string[]
  searching?: boolean
  onSelect: (id: string) => void
}

interface HoverInfo {
  node: TreeSnapshotNode
  x: number
  y: number
}

function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  const mid = (y1 + y2) / 2
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`
}

export function CommitGraph({
  nodes,
  selectedId,
  currentCheckoutId,
  matchIds,
  searching = false,
  onSelect,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [base, setBase] = useState<{ x: number; y: number } | null>(null)
  const [view, setView] = useState<{ w: number; h: number } | null>(null)
  const [hover, setHover] = useState<HoverInfo | null>(null)
  const dragRef = useRef<{
    sx: number
    sy: number
    ox: number
    oy: number
    captured: boolean
  } | null>(null)
  const didDragRef = useRef(false)

  const tree = useMemo(() => {
    const graphNodes = nodes.map((n) => ({ id: n.id, parentId: n.parentId }))
    return layoutCommitTree(graphNodes, { rowH: 52, laneW: 56, topPad: 48, leftPad: 72 })
  }, [nodes])

  const nodeById = useMemo(() => {
    const m = new Map<string, TreeSnapshotNode>()
    for (const n of nodes) m.set(n.id, n)
    return m
  }, [nodes])

  const branchColor = useMemo(() => {
    const m = new Map<string, string>()
    const seen = new Set<string>()
    let i = 0
    for (const n of nodes) {
      const b: string = n.branch ?? ''
      if (!b || seen.has(b)) continue
      seen.add(b)
      m.set(b, BRANCH_COLORS[i % BRANCH_COLORS.length] ?? '#8a735a')
      i++
    }
    return m
  }, [nodes])
  const colorOfBranch = (b: string | undefined): string => (b && branchColor.get(b)) || '#8a735a'
  const matchSet = useMemo(() => new Set(matchIds ?? []), [matchIds])

  const contentW = tree.width
  const contentH = tree.height

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const b = el.getBoundingClientRect()
      setView({ w: b.width, h: b.height })
      setBase({ x: (b.width - contentW) / 2, y: (b.height - contentH) / 2 })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [contentW, contentH])

  const posX = (base?.x ?? 0) + offset.x
  const posY = (base?.y ?? 0) + offset.y

  const baseRef = useRef(base)
  const offsetRef = useRef(offset)
  baseRef.current = base
  offsetRef.current = offset

  const visibleNodes = useMemo(() => {
    if (!view) return tree.nodes
    const pad = (view.h / zoom) * PAD_FACTOR + 200
    const viewTop = -posY / zoom
    const viewBottom = (view.h - posY) / zoom
    const viewLeft = -posX / zoom
    const viewRight = (view.w - posX) / zoom
    return tree.nodes.filter(
      (tn) =>
        tn.y >= viewTop - pad &&
        tn.y <= viewBottom + pad &&
        tn.x >= viewLeft - pad &&
        tn.x <= viewRight + pad,
    )
  }, [tree, view, zoom, posX, posY])

  const visibleIds = useMemo(() => new Set(visibleNodes.map((tn) => tn.id)), [visibleNodes])

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const handler = (e: WheelEvent): void => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
      setZoom((z) => {
        const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor))
        if (next === z) return z
        const rect = el.getBoundingClientRect()
        const mx = e.clientX - rect.left
        const my = e.clientY - rect.top
        const curPosX = (baseRef.current?.x ?? 0) + offsetRef.current.x
        const curPosY = (baseRef.current?.y ?? 0) + offsetRef.current.y
        const px = (mx - curPosX) / z
        const py = (my - curPosY) / z
        const npx = mx - px * next
        const npy = my - py * next
        const nb = baseRef.current
        if (nb) {
          setOffset({ x: npx - nb.x, y: npy - nb.y })
        }
        return next
      })
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [])

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: offset.x, oy: offset.y, captured: false }
    didDragRef.current = false
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    if (!d.captured) {
      if (Math.abs(dx) + Math.abs(dy) > 4) {
        d.captured = true
        didDragRef.current = true
        e.currentTarget.setPointerCapture?.(e.pointerId)
        setOffset({ x: d.ox + dx, y: d.oy + dy })
      }
    } else {
      setOffset({ x: d.ox + dx, y: d.oy + dy })
    }
  }

  function endDrag(): void {
    dragRef.current = null
  }

  function handleDotClick(id: string): void {
    if (didDragRef.current) return
    onSelect(id)
  }

  function hoverAt(e: React.MouseEvent, node: TreeSnapshotNode): void {
    const el = hostRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setHover({ node, x: e.clientX - r.left + 14, y: e.clientY - r.top + 14 })
  }

  const edges = useMemo(() => {
    const out: { id: string; x1: number; y1: number; x2: number; y2: number; c: string }[] = []
    const pos = new Map(tree.nodes.map((tn) => [tn.id, tn]))
    for (const tn of visibleNodes) {
      if (!tn.parentId) continue
      const p = pos.get(tn.parentId)
      if (!p || !visibleIds.has(tn.parentId)) continue
      const n = nodeById.get(tn.id)
      out.push({
        id: `${tn.id}->${tn.parentId}`,
        x1: p.x,
        y1: p.y,
        x2: tn.x,
        y2: tn.y,
        c: (n?.branch && branchColor.get(n.branch)) || '#8a735a',
      })
    }
    return out
  }, [visibleNodes, visibleIds, tree, nodeById, branchColor])

  return (
    <div
      ref={hostRef}
      className="relative h-full w-full cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={() => {
        endDrag()
        setHover(null)
      }}
      style={{
        backgroundColor: 'var(--color-surface)',
        backgroundImage:
          'radial-gradient(circle, color-mix(in srgb, var(--color-line-strong) 28%, transparent) 1px, transparent 1.5px)',
        backgroundSize: `${GRID * zoom}px ${GRID * zoom}px`,
        backgroundPosition: `${posX}px ${posY}px`,
      }}
    >
      {base && (
        <svg
          width={contentW}
          height={contentH}
          viewBox={`0 0 ${contentW} ${contentH}`}
          className="absolute block"
          style={{
            left: posX,
            top: posY,
            transform: `scale(${zoom})`,
            transformOrigin: '0 0',
          }}
          role="img"
          aria-label="commit 树"
        >
          <defs>
            <filter id="waw-node-glow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation="2.4" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {edges.map((e) => (
            <path
              key={e.id}
              d={edgePath(e.x1, e.y1, e.x2, e.y2)}
              fill="none"
              stroke={e.c}
              strokeWidth={1.75}
              strokeOpacity={0.38}
              strokeLinecap="round"
            />
          ))}

          {visibleNodes.map((tn) => {
            const n = nodeById.get(tn.id)
            if (!n) return null
            const isSel = tn.id === selectedId
            const isHead = tn.id === currentCheckoutId
            const c = colorOfBranch(n.branch)
            let isMerge = false
            if (tn.parentId) {
              const pn = nodeById.get(tn.parentId)
              if (pn && pn.branch !== n.branch) isMerge = true
            }
            const isMatch = matchSet.has(tn.id)
            const dim = searching && !isMatch
            return (
              <g
                key={tn.id}
                className="cursor-pointer"
                opacity={dim ? 0.22 : 1}
                filter={isSel ? 'url(#waw-node-glow)' : undefined}
                onClick={() => handleDotClick(tn.id)}
                onMouseEnter={(e) => hoverAt(e, n)}
                onMouseMove={(e) => hoverAt(e, n)}
                onMouseLeave={() => setHover(null)}
              >
                <circle cx={tn.x} cy={tn.y} r={HIT_R} fill="transparent" />
                {isMatch && searching ? (
                  <circle
                    cx={tn.x}
                    cy={tn.y}
                    r={DOT_R + 7}
                    fill="none"
                    stroke="var(--color-accent)"
                    strokeWidth={1.25}
                    opacity={0.55}
                  />
                ) : null}
                {isSel ? (
                  <circle
                    cx={tn.x}
                    cy={tn.y}
                    r={DOT_R + 9}
                    fill="var(--color-accent)"
                    opacity={0.16}
                  />
                ) : null}
                {isMerge ? (
                  <rect
                    x={tn.x - 9}
                    y={tn.y - 9}
                    width={18}
                    height={18}
                    rx={3}
                    transform={`rotate(45 ${tn.x} ${tn.y})`}
                    fill={c}
                    opacity={0.22}
                  />
                ) : null}
                {isHead ? (
                  <circle
                    cx={tn.x}
                    cy={tn.y}
                    r={DOT_R + 5}
                    fill="none"
                    stroke="var(--color-ok)"
                    strokeWidth={1.75}
                  />
                ) : null}
                <circle cx={tn.x} cy={tn.y} r={DOT_R} fill={c} />
                <circle cx={tn.x - 1.6} cy={tn.y - 1.8} r={2.4} fill="#fff" opacity={0.38} />
                {isSel ? (
                  <circle
                    cx={tn.x}
                    cy={tn.y}
                    r={DOT_R + 3.5}
                    fill="none"
                    stroke="var(--color-accent)"
                    strokeWidth={1.5}
                  />
                ) : null}
              </g>
            )
          })}
        </svg>
      )}

      {hover ? (
        <div
          className="pointer-events-none absolute z-10 w-64 rounded-xl border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2.5 shadow-[var(--shadow-raised)]"
          style={{ left: hover.x, top: hover.y }}
        >
          <div className="flex items-start gap-2">
            <span
              className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ background: colorOfBranch(hover.node.branch) }}
            />
            <p className="text-[13px] leading-snug font-medium text-[var(--color-ink)]">
              {hover.node.message}
            </p>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-ink-muted)]">
            <span>#{hover.node.seq}</span>
            <span>{hover.node.timeLabel}</span>
            <span className="font-mono">{hover.node.id.replace(/^sha256:/, '').slice(0, 8)}</span>
            {hover.node.id === currentCheckoutId ? (
              <span className="rounded-md bg-[var(--color-ok-soft)] px-1.5 py-px text-[var(--color-ok)]">
                HEAD
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none absolute right-3 bottom-3 rounded-lg border border-[var(--color-line)] bg-[var(--color-panel)]/90 px-2 py-1 font-mono text-[10px] text-[var(--color-ink-muted)]">
        {visibleNodes.length}/{tree.nodes.length} · {Math.round(zoom * 100)}%
      </div>
    </div>
  )
}
