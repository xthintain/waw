/**
 * 设计树面板：右侧副栏的「设计树」页签。
 *
 * 模型把一次设计（新项目或整体性改动）写成 模块 → 功能 → 能力/描述 的节点，
 * 这里按纵向缩进列表展示。用户的工作只有两件：看计划（tag），以及确认模型
 * 标记完成的节点——`done` 只能从这里产生。
 *
 * 大树（深 > 5 或某层兄弟 > 5）默认只显示当前分支，其余折成一行计数；顶部
 * 可切「看全部」。整棵树始终完整保存在宿主，聚焦只是展示层。
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import type { DesignNodeKind, DesignNodeStatus, DesignIssue } from '@waw/shared-types'
import {
  getDesignTreeVersion,
  readDesignTreeFor,
  subscribeDesignTrees,
  syncDesignTreeFromServer,
} from '../agent/design-tree-store'
import { getSidePaneVersion, sidePaneItems, subscribeSidePane } from '../agent/side-pane-store'
import {
  isTuiHostConnected,
  tuiDesignTreeConfirm,
  tuiDesignTreeReject,
} from '../agent/tui-host-api'
import { Icon, type IconName } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { DEMO_DESIGN_TREE } from '../fixtures'
import { designTreeRows } from '../lib/design-tree-rows'

const KIND_ICON: Record<DesignNodeKind, IconName> = {
  module: 'tree',
  feature: 'branch',
  capability: 'panes',
  description: 'timeline',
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

export function DesignTreePanel({ sessionId }: { sessionId: string }) {
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)

  const demo = isDemo()
  const live = readDesignTreeFor(sessionId)
  const tree = live ?? (demo ? DEMO_DESIGN_TREE : null)
  const [focusMode, setFocusMode] = useState<'auto' | 'all'>(readFocusPref)
  const [openNode, setOpenNode] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const rows = useMemo(
    () => (tree ? designTreeRows(tree, { mode: focusMode }) : null),
    [tree, focusMode],
  )
  // The toggle has to outlive the switch: in `all` mode `rows.focused` is false,
  // so reading it alone would strand the reader in "看全部" (and the preference
  // is persisted). Ask the auto rule how many nodes focusing would fold.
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

  // Follow the work: when the model moves on, bring the new current node into
  // view instead of leaving the reader to scroll and hunt for it.
  const currentNodeId = tree?.currentNodeId
  useEffect(() => {
    if (!currentNodeId) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${currentNodeId}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [currentNodeId, rows])

  function changeFocus(next: 'auto' | 'all') {
    setFocusMode(next)
    try {
      localStorage.setItem(FOCUS_KEY, next)
    } catch {
      /* preference is a nicety; a blocked storage must not break the panel */
    }
  }

  async function decide(nodeId: string, decision: 'confirm' | 'reject') {
    if (demo || !isTuiHostConnected() || busy) return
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
    if (!issue.nodeId) return
    setOpenNode(issue.nodeId)
    const row = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${issue.nodeId}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }

  if (!tree || !rows) {
    return (
      <div className="design-pane design-pane-empty">
        <p>模型还没有给出设计树。设计类任务开始后，模块、功能与能力会出现在这里。</p>
      </div>
    )
  }

  return (
    <div className="design-pane">
      <div className="design-summary">
        <span className="design-summary-main">
          已确认 {confirmed}/{total}
        </span>
        {awaiting > 0 ? <span className="design-summary-warn">{awaiting} 个待确认</span> : null}
        {tree.status === 'done' ? <span className="design-summary-ok">已结束</span> : null}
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
      </div>

      {verification ? (
        <div
          className="design-verify"
          data-status={verification.status}
          data-stale={stale ? 'true' : undefined}
        >
          <div className="design-verify-head">
            <i className="design-verify-dot" aria-hidden="true" />
            <span>
              {verification.status === 'running'
                ? `完整性验证中${run?.kind === 'task' && run.run.progress ? ` ${run.run.progress.done}/${run.run.progress.total}` : ''}`
                : verification.status === 'passed'
                  ? `完整性验证通过 · ${verification.checked} 个功能`
                  : `完整性验证未通过 · ${verification.issues.length} 项`}
            </span>
            {stale ? <span className="design-verify-stale">树已变更，需重新验证</span> : null}
          </div>
          {verification.status === 'failed' && verification.issues.length > 0 ? (
            <ul className="design-issues">
              {verification.issues.slice(0, 6).map((issue, index) => (
                <li key={`${issue.code}-${issue.nodeId ?? index}`}>
                  <button type="button" onClick={() => revealIssue(issue)} title={issue.message}>
                    {issue.nodeId ? <Icon name="alert" size={12} /> : null}
                    <span>{issue.message}</span>
                  </button>
                </li>
              ))}
              {verification.issues.length > 6 ? (
                <li className="design-issues-more">… 另有 {verification.issues.length - 6} 项</li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}

      {error ? <p className="design-error">{error}</p> : null}

      <ul className="design-rows" role="tree" aria-label="设计树" ref={listRef}>
        {rows.rows.map((row) => {
          if (row.synthetic) {
            return (
              <li
                key={row.id}
                className="design-row design-row-folded"
                style={{ '--design-indent': `${row.depth * 14}px` } as CSSProperties}
              >
                <Icon name="panes" size={12} />
                <span>{row.title}</span>
              </li>
            )
          }
          const open = openNode === row.id
          const node = tree.nodes.find((item) => item.id === row.id)
          return (
            <li
              key={row.id}
              className="design-row"
              data-node-id={row.id}
              data-status={row.status}
              data-kind={row.kind}
              data-current={row.id === tree.currentNodeId ? 'true' : undefined}
              data-open={open ? 'true' : undefined}
              style={{ '--design-indent': `${row.depth * 14}px` } as CSSProperties}
            >
              <div className="design-row-line">
                <button
                  type="button"
                  className="design-row-main"
                  onClick={() => setOpenNode(open ? null : row.id)}
                  aria-expanded={open}
                >
                  <Icon name={KIND_ICON[row.kind]} size={12} />
                  <span className="design-row-title">{row.title}</span>
                  {row.status === 'in_progress' ? (
                    <i className="design-live-dot" aria-hidden="true" />
                  ) : null}
                  <span className="design-row-status">{STATUS_LABEL[row.status]}</span>
                </button>
                {row.status === 'awaiting_confirmation' ? (
                  <span className="design-row-actions">
                    <Tip label="确认完成">
                      <button
                        type="button"
                        className="design-action confirm"
                        aria-label={`确认完成：${row.title}`}
                        disabled={demo || busy !== null}
                        onClick={() => void decide(row.id, 'confirm')}
                      >
                        <Icon name="check" size={13} />
                      </button>
                    </Tip>
                    <Tip label="打回继续修改">
                      <button
                        type="button"
                        className="design-action reject"
                        aria-label={`打回：${row.title}`}
                        disabled={demo || busy !== null}
                        onClick={() => void decide(row.id, 'reject')}
                      >
                        <Icon name="reject" size={13} />
                      </button>
                    </Tip>
                  </span>
                ) : null}
              </div>
              {open ? (
                <div className="design-row-body">
                  <p className="design-tag">{row.tag}</p>
                  {node?.note ? <p className="design-note">{node.note}</p> : null}
                  {node?.confirmedAt ? (
                    <p className="design-confirmed">
                      确认于 {new Date(node.confirmedAt).toLocaleString()}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="design-tag-preview">{row.tag.split('\n')[0]}</p>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
