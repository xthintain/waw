/**
 * 设计树横带：聊天与输入框之间的一条，节点从左到右排开。
 *
 * 右侧副栏最宽也只有 640px，纵向缩进列表把标题和 tag 挤在一起，所以设计树
 * 搬到这里：占聊天列的整宽，横向滚动；点一张卡在下方展开它的计划（tag）。
 * 副栏因此回到只展示「任务与汇报」。
 *
 * 模型仍然通过 `cmd::design::*` 改树，确认只能从这里发生。层级不再靠缩进，
 * 而由卡间连接符（↳ / → / ↰）、kind 标签与展开后的祖先路径共同表达。
 */
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type WheelEvent,
} from 'react'
import type { DesignNodeKind, DesignNodeStatus, DesignIssue } from '@waw/shared-types'
import {
  getDesignTreeVersion,
  readDesignTreeFor,
  subscribeDesignTrees,
  syncDesignTreeFromServer,
} from '../agent/design-tree-store'
import {
  designTreeBandFocus,
  getDesignTreeBandVersion,
  isDesignBandCollapsed,
  setDesignBandCollapsed,
  subscribeDesignTreeBand,
} from '../agent/design-tree-band-store'
import { getSidePaneVersion, sidePaneItems, subscribeSidePane } from '../agent/side-pane-store'
import {
  isTuiHostConnected,
  tuiDesignTreeConfirm,
  tuiDesignTreeReject,
} from '../agent/tui-host-api'
import { Icon, type IconName } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { DEMO_DESIGN_TREE } from '../fixtures'
import { bandConnector } from '../lib/design-tree-band'
import { designNodePath, designTreeRows, type DesignRow } from '../lib/design-tree-rows'
import { uiZoom } from '../lib/zoom'

const KIND_ICON: Record<DesignNodeKind, IconName> = {
  module: 'tree',
  feature: 'branch',
  capability: 'panes',
  description: 'timeline',
}

const KIND_LABEL: Record<DesignNodeKind, string> = {
  module: '模块',
  feature: '功能',
  capability: '能力',
  description: '描述',
}

const STATUS_LABEL: Record<DesignNodeStatus, string> = {
  pending: '未开始',
  in_progress: '进行中',
  awaiting_confirmation: '待确认',
  done: '已确认',
  blocked: '受阻',
  skipped: '已跳过',
}

const FOCUS_KEY = 'waw.designTreeFocus'

function isDemo(): boolean {
  const flag = (import.meta.env.VITE_DESKTOP_DEMO as string | undefined)?.trim()
  return flag === '1' || flag === 'true'
}

function readFocusPref(): 'auto' | 'all' {
  try {
    return localStorage.getItem(FOCUS_KEY) === 'all' ? 'all' : 'auto'
  } catch {
    return 'auto'
  }
}

/** Rects are zoomed screen pixels; `scrollLeft` is layout pixels. */
function centerInScroller(host: HTMLDivElement | null, el: HTMLElement): void {
  if (!host) return
  const hostRect = host.getBoundingClientRect()
  const elRect = el.getBoundingClientRect()
  const zoom = uiZoom()
  const offset = (elRect.left - hostRect.left) / zoom
  const target = host.scrollLeft + offset - (host.clientWidth - elRect.width / zoom) / 2
  host.scrollLeft = Math.max(0, Math.min(host.scrollWidth - host.clientWidth, target))
}

export function DesignTreeBand({ sessionId }: { sessionId: string }) {
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTreeBand, getDesignTreeBandVersion, getDesignTreeBandVersion)

  const demo = isDemo()
  const live = readDesignTreeFor(sessionId)
  const tree = live ?? (demo ? DEMO_DESIGN_TREE : null)
  const collapsed = isDesignBandCollapsed(sessionId)
  const [focusMode, setFocusMode] = useState<'auto' | 'all'>(readFocusPref)
  const [openNode, setOpenNode] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const servedFocus = useRef(0)

  const rows = useMemo(
    () => (tree ? designTreeRows(tree, { mode: focusMode }) : null),
    [tree, focusMode],
  )
  // `all` mode reports `focused:false`, so the toggle cannot read it alone.
  const autoRows = useMemo(() => (tree ? designTreeRows(tree) : null), [tree])
  const hiddenByFocus = autoRows?.hidden ?? 0
  const canToggleFocus = Boolean(autoRows?.focused) && (focusMode === 'all' || hiddenByFocus > 0)

  const awaiting = tree
    ? tree.nodes.filter((node) => node.status === 'awaiting_confirmation').length
    : 0
  const confirmed = tree ? tree.nodes.filter((node) => node.status === 'done').length : 0
  const total = tree?.nodes.length ?? 0
  const verification = tree?.verification
  const stale = Boolean(verification && verification.revision !== tree?.revision)
  const run = verification?.runId
    ? sidePaneItems(sessionId).find(
        (item) => item.kind === 'task' && item.run.id === verification.runId,
      )
    : undefined

  function changeFocus(next: 'auto' | 'all') {
    setFocusMode(next)
    try {
      localStorage.setItem(FOCUS_KEY, next)
    } catch {
      /* preference is a nicety; a blocked storage must not break the band */
    }
  }

  function revealNode(nodeId: string) {
    setOpenNode(nodeId)
    const el = scrollerRef.current?.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)
    if (el) centerInScroller(scrollerRef.current, el)
  }

  // The dock cannot draw the band: it asks, and the band expands, opens the
  // first node waiting for confirmation, and shows it.
  const focusRequest = designTreeBandFocus()
  useEffect(() => {
    if (!focusRequest || focusRequest.sessionId !== sessionId) return
    if (servedFocus.current === focusRequest.token) return
    servedFocus.current = focusRequest.token
    if (!tree) return
    const all = designTreeRows(tree, { mode: 'all' }).rows
    const target = all.find((row) => !row.synthetic && row.status === 'awaiting_confirmation')
    if (!target) return
    const visible = rows?.rows.some((row) => row.id === target.id)
    if (!visible) changeFocus('all')
    revealNode(target.id)
    // Deliberately one-shot: re-running on every `rows` change would drag the
    // reader back to this card after they moved on.
  }, [focusRequest?.token, sessionId, tree])

  // Follow the work: when the model moves on, center the new current node.
  const currentNodeId = tree?.currentNodeId
  useEffect(() => {
    if (collapsed || !currentNodeId) return
    const el = scrollerRef.current?.querySelector<HTMLElement>(`[data-node-id="${currentNodeId}"]`)
    if (el) centerInScroller(scrollerRef.current, el)
  }, [currentNodeId, rows, collapsed])

  // A node can disappear (deleted, or folded away by a focus switch).
  useEffect(() => {
    if (!openNode || !rows) return
    if (!rows.rows.some((row) => row.id === openNode && !row.synthetic)) setOpenNode(null)
  }, [openNode, rows])

  async function decide(nodeId: string, decision: 'confirm' | 'reject') {
    if (demo) {
      setError('演示模式下不能确认')
      return
    }
    if (!isTuiHostConnected()) {
      setError('宿主未连接，无法确认；等连接恢复后再试')
      return
    }
    if (busy) return
    setBusy(nodeId)
    setError(null)
    try {
      const result =
        decision === 'confirm'
          ? await tuiDesignTreeConfirm({ sessionId, nodeId })
          : await tuiDesignTreeReject({ sessionId, nodeId })
      if (!result.ok) setError(result.message ?? '操作失败')
      else if (result.tree) syncDesignTreeFromServer(sessionId, result.tree)
    } finally {
      setBusy(null)
    }
  }

  function revealIssue(issue: DesignIssue) {
    if (issue.nodeId) revealNode(issue.nodeId)
  }

  function onWheel(event: WheelEvent<HTMLDivElement>) {
    const host = scrollerRef.current
    if (!host) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (delta === 0) return
    const max = host.scrollWidth - host.clientWidth
    if (max <= 0) return
    event.preventDefault()
    host.scrollLeft = Math.max(0, Math.min(max, host.scrollLeft + delta))
  }

  if (!tree || !rows) return null

  const openRow = openNode ? rows.rows.find((row) => row.id === openNode) : undefined
  const openData = openNode ? tree.nodes.find((node) => node.id === openNode) : undefined
  const path = openNode ? designNodePath(tree, openNode) : []

  return (
    <section className="design-band" data-collapsed={collapsed ? 'true' : undefined}>
      <header className="design-band-head">
        <Icon name="tree" size={13} />
        <strong className="design-band-title">设计树</strong>
        <span className="design-band-count">
          {confirmed}/{total} 已确认
        </span>
        {awaiting > 0 ? <span className="design-band-warn">{awaiting} 个待确认</span> : null}
        {tree.status === 'done' ? <span className="design-band-ok">已结束</span> : null}
        {verification ? (
          <span className="design-band-verify" data-status={verification.status}>
            <i className="design-verify-dot" aria-hidden="true" />
            {verification.status === 'running'
              ? `验证中${run?.kind === 'task' && run.run.progress ? ` ${run.run.progress.done}/${run.run.progress.total}` : ''}`
              : verification.status === 'passed'
                ? `验证通过 · ${verification.checked} 个功能`
                : `验证未通过 · ${verification.issues.length} 项`}
          </span>
        ) : null}
        {stale ? <span className="design-band-stale">树已变更，需重新验证</span> : null}
        {canToggleFocus ? (
          <Tip label={focusMode === 'all' ? '只看当前分支' : '看全部节点'}>
            <button
              type="button"
              className="design-focus-toggle"
              aria-label={focusMode === 'all' ? '只看当前分支' : '看全部节点'}
              aria-pressed={focusMode === 'all'}
              onClick={() => changeFocus(focusMode === 'all' ? 'auto' : 'all')}
            >
              <Icon name={focusMode === 'all' ? 'tree' : 'panes'} size={13} />
              {focusMode === 'all' ? null : (
                <span className="design-focus-count">{hiddenByFocus}</span>
              )}
            </button>
          </Tip>
        ) : null}
        <Tip label={collapsed ? '展开设计树' : '收起设计树'}>
          <button
            type="button"
            className="design-band-toggle"
            aria-label={collapsed ? '展开设计树' : '收起设计树'}
            aria-expanded={!collapsed}
            onClick={() => setDesignBandCollapsed(sessionId, !collapsed)}
          >
            <Icon name="chevron" size={13} />
          </button>
        </Tip>
      </header>

      {collapsed ? null : (
        <>
          {verification?.status === 'failed' && verification.issues.length > 0 ? (
            <div className="design-band-issues">
              {verification.issues.slice(0, 3).map((issue, index) => (
                <button
                  type="button"
                  key={`${issue.code}-${issue.nodeId ?? index}`}
                  className="design-issue-chip"
                  onClick={() => revealIssue(issue)}
                  title={issue.message}
                >
                  {issue.nodeId ? <Icon name="alert" size={11} /> : null}
                  <span>{issue.message}</span>
                </button>
              ))}
              {verification.issues.length > 3 ? (
                <span className="design-band-issues-more">
                  另有 {verification.issues.length - 3} 项
                </span>
              ) : null}
            </div>
          ) : null}

          {error ? <p className="design-band-error">{error}</p> : null}

          <div
            className="design-band-strip"
            aria-label="设计树节点"
            ref={scrollerRef}
            onWheel={onWheel}
          >
            {rows.rows.map((row, index) => {
              const previous = index === 0 ? null : rows.rows[index - 1]
              const connector = bandConnector(previous?.depth ?? null, row.depth)
              return (
                <Fragment key={row.id}>
                  {connector ? (
                    <span className="design-connector" aria-hidden="true">
                      {connector}
                    </span>
                  ) : null}
                  {row.synthetic ? (
                    <FoldedCard row={row} onShowAll={() => changeFocus('all')} />
                  ) : (
                    <NodeCard
                      row={row}
                      current={row.id === tree.currentNodeId}
                      open={openNode === row.id}
                      busy={busy !== null}
                      demo={demo}
                      onToggle={() => setOpenNode(openNode === row.id ? null : row.id)}
                      onDecide={(decision) => void decide(row.id, decision)}
                    />
                  )}
                </Fragment>
              )
            })}
          </div>

          {openRow && !openRow.synthetic ? (
            <div className="design-band-detail" role="region" aria-label="节点计划">
              {path.length > 1 ? (
                <p className="design-band-path">
                  {path
                    .slice(0, -1)
                    .map((node) => node.title)
                    .join(' / ')}
                </p>
              ) : null}
              <p className="design-tag">{openRow.tag}</p>
              {openData?.note ? <p className="design-note">{openData.note}</p> : null}
              {openData?.confirmedAt ? (
                <p className="design-confirmed">
                  确认于 {new Date(openData.confirmedAt).toLocaleString()}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}

function NodeCard({
  row,
  current,
  open,
  busy,
  demo,
  onToggle,
  onDecide,
}: {
  row: DesignRow
  current: boolean
  open: boolean
  busy: boolean
  demo: boolean
  onToggle: () => void
  onDecide: (decision: 'confirm' | 'reject') => void
}) {
  return (
    <div
      className="design-card"
      data-status={row.status}
      data-kind={row.kind}
      data-current={current ? 'true' : undefined}
      data-open={open ? 'true' : undefined}
      data-node-id={row.id}
      style={{ '--design-depth': Math.min(row.depth, 3) } as CSSProperties}
    >
      <button
        type="button"
        className="design-card-main"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={`${row.title}，${KIND_LABEL[row.kind]}，${STATUS_LABEL[row.status]}`}
        title={row.title}
      >
        <span className="design-card-top">
          <Icon name={KIND_ICON[row.kind]} size={12} />
          <span className="design-card-title">{row.title}</span>
          {row.status === 'in_progress' ? (
            <i className="design-live-dot" aria-hidden="true" />
          ) : null}
        </span>
        <span className="design-card-meta">
          <span className="design-card-kind">{KIND_LABEL[row.kind]}</span>
          <span className="design-card-status">{STATUS_LABEL[row.status]}</span>
        </span>
      </button>
      {row.status === 'awaiting_confirmation' ? (
        <span className="design-card-actions">
          <Tip label="确认完成">
            <button
              type="button"
              className="design-action confirm"
              aria-label={`确认完成：${row.title}`}
              disabled={demo || busy}
              onClick={() => onDecide('confirm')}
            >
              <Icon name="check" size={13} />
            </button>
          </Tip>
          <Tip label="打回继续修改">
            <button
              type="button"
              className="design-action reject"
              aria-label={`打回：${row.title}`}
              disabled={demo || busy}
              onClick={() => onDecide('reject')}
            >
              <Icon name="reject" size={13} />
            </button>
          </Tip>
        </span>
      ) : null}
    </div>
  )
}

function FoldedCard({ row, onShowAll }: { row: DesignRow; onShowAll: () => void }) {
  return (
    <div className="design-card design-card-folded">
      <button
        type="button"
        className="design-card-main"
        onClick={onShowAll}
        aria-label={`${row.title}，查看全部节点`}
        title={row.title}
      >
        <span className="design-card-top">
          <Icon name="panes" size={12} />
          <span className="design-card-title">{row.title}</span>
        </span>
        <span className="design-card-meta">
          <span className="design-card-kind">折叠</span>
        </span>
      </button>
    </div>
  )
}
