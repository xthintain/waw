/**
 * 副栏「设计树」页签：文本树 + 节点详细设计。
 *
 * 树用 `tree(1)` 的写法（`├─` / `└─` / 竖线引导）铺成纯文本行，模型推进时当前
 * 节点自动滚到中间；点一行进入该节点的详细设计（概述 / 机制 / 策略 / 架构 /
 * 边界 / 验收），子设计可继续下钻，计划可就地编辑。
 *
 * `done` 只能由用户产生：模型把节点推到 `awaiting_confirmation`，这里的
 * 确认 / 打回走宿主 `/design-tree/*`。demo 没有宿主，同一套操作作用在本地
 * 副本上，交互仍然完整。
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import type {
  DesignIssue,
  DesignNode,
  DesignNodeKind,
  DesignNodeStatus,
  DesignTree,
} from '@waw/shared-types'
import {
  getDesignTreeVersion,
  readDesignTreeFor,
  subscribeDesignTrees,
  syncDesignTreeFromServer,
} from '../agent/design-tree-store'
import {
  designPaneFocus,
  getPaneTabVersion,
  subscribePaneTab,
  takeDesignPaneFocus,
} from '../agent/pane-tab-store'
import { getSidePaneVersion, sidePaneItems, subscribeSidePane } from '../agent/side-pane-store'
import {
  isTuiHostConnected,
  tuiDesignTreeConfirm,
  tuiDesignTreeReject,
  tuiDesignTreeRunCancel,
  tuiDesignTreeRunStart,
  tuiDesignTreeUpdate,
} from '../agent/tui-host-api'
import { DEMO_DESIGN_TREE } from '../fixtures'
import { designDocForEdit, parseDesignDoc, type DesignDocSection } from '../lib/design-tree-doc'
import {
  controlFor,
  controlLabel,
  executionDetail,
  executionLabel,
  runnableLeaves,
} from '../lib/design-tree-execution'
import { designChildren, designNodePath } from '../lib/design-tree-rows'
import { designTextRows, type DesignTextRow } from '../lib/design-tree-text'
import { panelIssues, showsVerification } from '../lib/design-tree-verification'
import { isDemoMode } from '../lib/demo-mode'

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

const STATUS_GLYPH: Record<DesignNodeStatus, string> = {
  pending: '○',
  in_progress: '●',
  awaiting_confirmation: '◆',
  done: '✓',
  blocked: '✕',
  skipped: '–',
}

/** 树里只在根与功能上标类型：能力/描述由层级本身说明。 */
function showsKind(row: DesignTextRow): boolean {
  return row.root || row.node.kind === 'feature'
}

function nowIso(): string {
  return new Date().toISOString()
}

export function DesignTreePane({ sessionId }: { sessionId: string }) {
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribePaneTab, getPaneTabVersion, getPaneTabVersion)

  const demo = isDemoMode()
  const tree = readDesignTreeFor(sessionId) ?? (demo ? DEMO_DESIGN_TREE : null)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [depsDraft, setDepsDraft] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [flashId, setFlashId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const detailRef = useRef<HTMLDivElement>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const followedCurrent = useRef<string | null>(null)

  const rows = useMemo(() => (tree ? designTextRows(tree) : []), [tree])
  const selected = tree && selectedId ? tree.nodes.find((node) => node.id === selectedId) : null

  const done = tree ? tree.nodes.filter((node) => node.status === 'done').length : 0
  const total = tree?.nodes.length ?? 0
  const awaiting = tree
    ? tree.nodes.filter((node) => node.status === 'awaiting_confirmation').length
    : 0
  const verification = tree?.verification
  const issues = panelIssues(verification)
  const execution = tree?.execution
  const control = controlFor(tree)
  const stale = Boolean(verification && tree && verification.revision !== tree.revision)
  const run =
    verification?.runId && sessionId
      ? sidePaneItems(sessionId).find(
          (item) => item.kind === 'task' && item.run.id === verification.runId,
        )
      : undefined

  function flashAndCenter(nodeId: string, flash = true): void {
    const scroller = scrollRef.current
    if (!scroller) return
    const row = scroller.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)
    if (!row) return
    // `offsetTop` is relative to the nearest positioned ancestor, not the
    // scroller; measure both boxes so centring stays correct.
    const rowTop =
      row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    scroller.scrollTo({
      top: Math.max(0, rowTop - scroller.clientHeight / 2 + row.offsetHeight / 2),
      behavior: 'smooth',
    })
    if (!flash) return
    setFlashId(nodeId)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashId(null), 1_000)
  }

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current)
    },
    [],
  )

  // The model advanced: centre the new current node once, and leave the reader
  // alone on later re-renders and while a node's design is open.
  useEffect(() => {
    const current = tree?.currentNodeId ?? null
    if (!tree || detail || !current) {
      followedCurrent.current = current
      return
    }
    if (current === followedCurrent.current) return
    // Mark as followed inside the frame, not before it: a render that cancels
    // the frame (StrictMode's double effect run) must leave the follow pending.
    const frame = requestAnimationFrame(() => {
      followedCurrent.current = current
      flashAndCenter(current)
    })
    return () => cancelAnimationFrame(frame)
  }, [tree, detail])

  // Mode dock's "there is a node to answer" lands on the pane's design tab:
  // open that node's design rather than making the reader find it.
  const focus = designPaneFocus()
  const focusToken = focus && focus.sessionId === sessionId ? focus.token : 0
  useEffect(() => {
    if (!focusToken || !tree) return
    const served = takeDesignPaneFocus(sessionId, focusToken)
    if (!served) return
    const targetId =
      served.nodeId ??
      tree.nodes.find((node) => node.status === 'awaiting_confirmation')?.id ??
      tree.currentNodeId
    if (!targetId) return
    setSelectedId(targetId)
    setDetail(true)
    setEditing(false)
    setError(null)
  }, [focusToken, sessionId, tree])

  // A different node's design starts at its top, not at the previous scroll.
  useEffect(() => {
    detailRef.current?.scrollTo({ top: 0 })
  }, [selectedId])

  // The open node can disappear when the model restructures the tree; the pane
  // falls back to the tree and must not keep treating itself as "in detail".
  useEffect(() => {
    if (detail && !selected) setDetail(false)
  }, [detail, selected])

  function openNode(nodeId: string): void {
    setSelectedId(nodeId)
    setDetail(true)
    setEditing(false)
    setError(null)
  }

  function backToTree(): void {
    const keep = selectedId
    setDetail(false)
    setEditing(false)
    if (keep) requestAnimationFrame(() => flashAndCenter(keep, false))
  }

  // Demo has no host: apply the same mutation locally, then publish it through
  // the store the rest of the shell reads, so tab badges and the dock agree.
  function mutateDemo(change: (next: DesignTree) => void): void {
    if (!tree) return
    const next = structuredClone(tree)
    change(next)
    next.revision += 1
    next.updatedAt = nowIso()
    syncDesignTreeFromServer(sessionId, next)
  }

  async function decide(node: DesignNode, decision: 'confirm' | 'reject'): Promise<void> {
    if (!tree || busy) return
    setError(null)
    setBusy(node.id)
    try {
      if (demo) {
        mutateDemo((next) => {
          const row = next.nodes.find((item) => item.id === node.id)
          if (!row) return
          if (decision === 'confirm') {
            row.status = 'done'
            row.confirmedAt = nowIso()
            row.updatedAt = nowIso()
            return
          }
          row.status = 'in_progress'
          row.note = '已打回：按新计划继续修改'
          row.updatedAt = nowIso()
          delete row.confirmedAt
          if (next.currentNodeId !== row.id) next.currentNodeId = row.id
        })
        return
      }
      if (!isTuiHostConnected()) {
        setError('宿主未连接')
        return
      }
      const result =
        decision === 'confirm'
          ? await tuiDesignTreeConfirm({ sessionId, nodeId: node.id })
          : await tuiDesignTreeReject({ sessionId, nodeId: node.id })
      if (!result.ok) setError(result.message ?? '操作失败')
      else if (result.tree) syncDesignTreeFromServer(sessionId, result.tree)
    } finally {
      setBusy(null)
    }
  }

  async function saveDoc(node: DesignNode, text: string, dependsOn: string[]): Promise<void> {
    const tag = text.trim()
    if (!tag) {
      setError('设计文档不能为空')
      return
    }
    const deps = dependsOn.filter((id) => id !== node.id)
    const depsChanged =
      deps.length !== (node.dependsOn ?? []).length ||
      deps.some((id) => !(node.dependsOn ?? []).includes(id))
    if (!tree || (tag === node.tag && !depsChanged)) {
      setEditing(false)
      return
    }
    setError(null)
    setBusy(node.id)
    try {
      if (demo) {
        const at = nowIso()
        mutateDemo((next) => {
          const row = next.nodes.find((item) => item.id === node.id)
          if (!row) return
          row.tag = tag
          if (deps.length > 0) row.dependsOn = deps
          else delete row.dependsOn
          row.updatedAt = at
          if (row.status === 'done' || row.status === 'awaiting_confirmation') {
            row.status = 'pending'
            row.note = `计划已更新（${at}），需按新 tag 重新实现并确认`
            delete row.confirmedAt
            if (next.currentNodeId === row.id) delete next.currentNodeId
          }
        })
        setEditing(false)
        return
      }
      if (!isTuiHostConnected()) {
        setError('宿主未连接')
        return
      }
      const result = await tuiDesignTreeUpdate({
        sessionId,
        nodeId: node.id,
        tag,
        ...(depsChanged ? { dependsOn: deps } : {}),
      })
      if (!result.ok) {
        setError(result.message ?? '保存失败')
        return
      }
      if (result.tree) syncDesignTreeFromServer(sessionId, result.tree)
      setEditing(false)
    } finally {
      setBusy(null)
    }
  }

  async function startRun(): Promise<void> {
    if (!tree || busy) return
    setError(null)
    if (demo) {
      const at = nowIso()
      mutateDemo((next) => {
        const leaves = runnableLeaves(next)
        next.execution = {
          id: `demo-${Date.now()}`,
          status: 'running',
          phase: 'implementing',
          startedAt: at,
          maxConcurrent: 3,
          entries: leaves.map((node) => ({
            nodeId: node.id,
            state: 'running',
            dependsOn: [...(node.dependsOn ?? [])],
            attempts: 1,
            startedAt: at,
          })),
        }
        for (const node of leaves) node.status = 'in_progress'
        delete next.currentNodeId
      })
      return
    }
    if (!isTuiHostConnected()) {
      setError('宿主未连接')
      return
    }
    setBusy('run')
    try {
      const result = await tuiDesignTreeRunStart({ sessionId })
      if (!result.ok) setError(result.message ?? '启动失败')
      else if (result.tree) syncDesignTreeFromServer(sessionId, result.tree)
    } finally {
      setBusy(null)
    }
  }

  async function stopRun(): Promise<void> {
    if (!tree || busy) return
    setError(null)
    if (demo) {
      const at = nowIso()
      mutateDemo((next) => {
        const execution = next.execution
        if (!execution) return
        execution.status = 'cancelled'
        delete execution.phase
        execution.endedAt = at
        for (const entry of execution.entries) {
          if (entry.state === 'running') entry.state = 'waiting'
        }
        for (const node of next.nodes) {
          if (node.status === 'in_progress') node.status = 'pending'
        }
      })
      return
    }
    if (!isTuiHostConnected()) {
      setError('宿主未连接')
      return
    }
    setBusy('run')
    try {
      const result = await tuiDesignTreeRunCancel({ sessionId })
      if (!result.ok) setError(result.message ?? '停止失败')
      else if (result.tree) syncDesignTreeFromServer(sessionId, result.tree)
    } finally {
      setBusy(null)
    }
  }

  if (!tree) return null

  const canMutate = tree.status === 'active'

  return (
    <div className="design-pane">
      {detail && selected ? (
        <NodeDetail
          tree={tree}
          node={selected}
          issue={issues.find((item) => item.nodeId === selected.id)}
          editing={editing}
          draft={draft}
          depsDraft={depsDraft}
          depsCandidates={tree.nodes.filter(
            (node) =>
              node.id !== selected.id &&
              (node.kind === 'capability' || node.kind === 'description'),
          )}
          busy={busy}
          error={error}
          canMutate={canMutate}
          detailRef={detailRef}
          onBack={backToTree}
          onEdit={() => {
            setDraft(designDocForEdit(selected.tag))
            setDepsDraft(selected.dependsOn ?? [])
            setEditing(true)
            setError(null)
          }}
          onDraft={setDraft}
          onDeps={setDepsDraft}
          onCancel={() => {
            setEditing(false)
            setError(null)
          }}
          onSave={() => void saveDoc(selected, draft, depsDraft)}
          onChild={openNode}
          onConfirm={() => void decide(selected, 'confirm')}
          onReject={() => void decide(selected, 'reject')}
        />
      ) : (
        <>
          <div className="design-summary">
            <span className="design-summary-count">
              {done}/{total} 已确认
            </span>
            {awaiting > 0 ? <span className="design-summary-warn">{awaiting} 个待确认</span> : null}
            {tree.status === 'done' ? <span className="design-summary-ok">已结束</span> : null}
            {showsVerification(verification, issues) ? (
              <span className="design-verify" data-status={verification.status}>
                <i aria-hidden="true" />
                {verification.status === 'running'
                  ? `验证中${
                      run?.kind === 'task' && run.run.progress
                        ? ` ${run.run.progress.done}/${run.run.progress.total}`
                        : ''
                    }`
                  : verification.status === 'passed'
                    ? `验证通过 · ${verification.checked} 个功能`
                    : `验证未通过 · ${issues.length} 项`}
              </span>
            ) : null}
            {stale ? <span className="design-stale">树已变更，需重新验证</span> : null}
          </div>

          {execution || control !== 'none' ? (
            <div className="design-run" data-status={execution?.status ?? 'idle'}>
              {execution ? (
                <span className="design-run-label" title={executionDetail(execution) || undefined}>
                  <i aria-hidden="true" />
                  {executionLabel(execution)}
                </span>
              ) : (
                <span className="design-run-label" />
              )}
              {control === 'stop' ? (
                <button
                  type="button"
                  className="design-run-action"
                  disabled={busy === 'run'}
                  aria-label="停止并行实现"
                  onClick={() => void stopRun()}
                >
                  停止
                </button>
              ) : control !== 'none' ? (
                <button
                  type="button"
                  className="design-run-action"
                  disabled={busy === 'run' || tree.status !== 'active'}
                  onClick={() => void startRun()}
                >
                  {controlLabel(control)}
                </button>
              ) : null}
            </div>
          ) : null}

          {error ? <p className="design-error">{error}</p> : null}

          {issues.length > 0 ? (
            <div className="design-issues">
              {issues.slice(0, 5).map((issue, index) =>
                issue.nodeId ? (
                  <IssueButton
                    key={`${issue.code}-${issue.nodeId}-${index}`}
                    issue={issue}
                    onOpen={() => openNode(issue.nodeId as string)}
                  />
                ) : (
                  <span
                    key={`${issue.code}-${index}`}
                    className="design-issue"
                    title={issue.message}
                  >
                    {issue.message}
                  </span>
                ),
              )}
              {issues.length > 5 ? (
                <span className="design-issues-more">另有 {issues.length - 5} 项</span>
              ) : null}
            </div>
          ) : null}

          <div className="design-tree-scroll" ref={scrollRef}>
            <div className="design-tree" role="tree" aria-label="设计树节点">
              {rows.map((row) => (
                <button
                  key={row.node.id}
                  type="button"
                  role="treeitem"
                  className="design-tree-row"
                  data-node-id={row.node.id}
                  data-status={row.node.status}
                  data-root={row.root ? 'true' : undefined}
                  data-current={row.node.id === tree.currentNodeId ? 'true' : undefined}
                  data-flash={row.node.id === flashId ? 'true' : undefined}
                  aria-selected={row.node.id === selectedId && detail}
                  aria-label={`${row.node.title}，${KIND_LABEL[row.node.kind]}，${
                    STATUS_LABEL[row.node.status]
                  }`}
                  onClick={() => openNode(row.node.id)}
                >
                  {row.guide || row.prefix ? (
                    <span className="design-guide" aria-hidden="true">
                      {row.guide}
                      {row.prefix}
                    </span>
                  ) : null}
                  <span className="design-glyph" aria-hidden="true">
                    {STATUS_GLYPH[row.node.status]}
                  </span>
                  <span className="design-row-title">{row.node.title}</span>
                  {showsKind(row) ? (
                    <span className="design-row-kind">{KIND_LABEL[row.node.kind]}</span>
                  ) : null}
                  {row.node.id === tree.currentNodeId ? (
                    <span className="design-now">当前</span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function IssueButton({ issue, onOpen }: { issue: DesignIssue; onOpen: () => void }) {
  return (
    <button type="button" className="design-issue" title={issue.message} onClick={onOpen}>
      <span aria-hidden="true">✕</span>
      <span>{issue.message}</span>
    </button>
  )
}

function NodeDetail({
  tree,
  node,
  issue,
  editing,
  draft,
  depsDraft,
  depsCandidates,
  busy,
  error,
  canMutate,
  detailRef,
  onBack,
  onEdit,
  onDraft,
  onDeps,
  onCancel,
  onSave,
  onChild,
  onConfirm,
  onReject,
}: {
  tree: DesignTree
  node: DesignNode
  issue?: DesignIssue
  editing: boolean
  draft: string
  depsDraft: string[]
  depsCandidates: DesignNode[]
  busy: string | null
  error: string | null
  canMutate: boolean
  detailRef: RefObject<HTMLDivElement>
  onBack: () => void
  onEdit: () => void
  onDraft: (text: string) => void
  onDeps: (ids: string[]) => void
  onCancel: () => void
  onSave: () => void
  onChild: (nodeId: string) => void
  onConfirm: () => void
  onReject: () => void
}) {
  const sections = parseDesignDoc(node.tag)
  const children = designChildren(tree, node.id)
  const path = designNodePath(tree, node.id).slice(0, -1)
  const waiting = node.status === 'awaiting_confirmation'
  const working = busy === node.id
  const deps = node.dependsOn ?? []
  const depTitle = (id: string): string => tree.nodes.find((item) => item.id === id)?.title ?? id
  const addableDeps = depsCandidates.filter((candidate) => !depsDraft.includes(candidate.id))

  return (
    <>
      <div className="design-detail-top">
        <button type="button" className="design-back" onClick={onBack}>
          ← 设计树
        </button>
        <span className="design-detail-mode">
          {KIND_LABEL[node.kind]} · {STATUS_LABEL[node.status]}
        </span>
        <button
          type="button"
          className="design-edit"
          disabled={!canMutate || editing || working}
          onClick={onEdit}
        >
          编辑
        </button>
      </div>

      <div className="design-detail-scroll" ref={detailRef}>
        <h2 className="design-detail-title">{node.title}</h2>
        <div className="design-detail-meta">
          <span className="design-kind-chip">{KIND_LABEL[node.kind]}</span>
          <span className="design-status-chip" data-status={node.status}>
            {STATUS_LABEL[node.status]}
          </span>
          {node.id === tree.currentNodeId ? <span className="design-now">当前</span> : null}
        </div>
        {path.length > 0 ? (
          <p className="design-path">{path.map((item) => item.title).join(' / ')}</p>
        ) : null}

        {deps.length > 0 ? (
          <section className="design-deps">
            <h3>依赖</h3>
            <div className="design-dep-list">
              {deps.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="design-dep-chip"
                  disabled={!tree.nodes.some((item) => item.id === id)}
                  title={depTitle(id)}
                  onClick={() => {
                    if (tree.nodes.some((item) => item.id === id)) onChild(id)
                  }}
                >
                  {depTitle(id)}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {issue ? (
          <p className="design-issue-banner">
            <span aria-hidden="true">✕</span>
            <span>{issue.message}</span>
          </p>
        ) : null}

        {error ? <p className="design-error">{error}</p> : null}

        {node.note ? <p className="design-note">{node.note}</p> : null}

        {editing ? (
          <>
            <textarea
              className="design-editor"
              spellCheck={false}
              value={draft}
              onChange={(event) => onDraft(event.target.value)}
            />
            <div className="design-dep-editor">
              <h3>依赖</h3>
              <div className="design-dep-list">
                {depsDraft.map((id) => (
                  <span key={id} className="design-dep-chip">
                    {depTitle(id)}
                    <button
                      type="button"
                      className="design-dep-remove"
                      aria-label={`移除依赖 ${depTitle(id)}`}
                      onClick={() => onDeps(depsDraft.filter((item) => item !== id))}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              {addableDeps.length > 0 ? (
                <select
                  className="design-dep-add"
                  value=""
                  disabled={working}
                  aria-label="添加依赖"
                  onChange={(event) => {
                    const id = event.target.value
                    if (!id) return
                    onDeps([...depsDraft, id])
                    event.target.value = ''
                  }}
                >
                  <option value="">添加依赖…</option>
                  {addableDeps.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.title}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            <div className="design-editor-actions">
              <button
                type="button"
                className="design-action primary"
                disabled={working}
                onClick={onSave}
              >
                保存
              </button>
              <button type="button" className="design-action" disabled={working} onClick={onCancel}>
                取消
              </button>
            </div>
          </>
        ) : sections.length > 0 ? (
          sections.map((section) => <DocSection key={section.title} section={section} />)
        ) : (
          <p className="design-empty">这个节点还没有设计细节。</p>
        )}

        {children.length > 0 ? (
          <section className="design-children">
            <h3>子设计</h3>
            {children.map((child) => (
              <button
                key={child.id}
                type="button"
                className="design-child-row"
                data-status={child.status}
                aria-label={`${child.title}，${STATUS_LABEL[child.status]}`}
                onClick={() => onChild(child.id)}
              >
                <span className="design-glyph" aria-hidden="true">
                  {STATUS_GLYPH[child.status]}
                </span>
                <span className="design-child-title">{child.title}</span>
                <span className="design-child-status">{STATUS_LABEL[child.status]}</span>
              </button>
            ))}
          </section>
        ) : null}

        {node.confirmedAt ? (
          <p className="design-confirmed">确认于 {new Date(node.confirmedAt).toLocaleString()}</p>
        ) : null}
      </div>

      {waiting ? (
        <div className="design-detail-actions">
          <button
            type="button"
            className="design-action primary"
            disabled={working || !canMutate}
            onClick={onConfirm}
          >
            确认完成
          </button>
          <button
            type="button"
            className="design-action"
            disabled={working || !canMutate}
            onClick={onReject}
          >
            打回继续修改
          </button>
        </div>
      ) : null}
    </>
  )
}

function DocSection({ section }: { section: DesignDocSection }) {
  return (
    <section className="design-doc-section">
      <h3>{section.title}</h3>
      {section.items.map((item, index) => (
        <div
          key={`${item.title ?? 'text'}-${index}`}
          className={item.title ? 'design-doc-item' : 'design-doc-item plain'}
        >
          {item.title ? <strong>{item.title}</strong> : null}
          <p>{item.body}</p>
        </div>
      ))}
    </section>
  )
}
