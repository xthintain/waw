/**
 * The node-tree workspace: one component, two layouts.
 *
 * `panel` docks beside the conversation (a grid track of `.standard` or
 * `.focus-body`); `full` covers the desk, for a project with enough branches
 * that a 320–500px rail is not enough. Switching layout is a preference, not a
 * navigation: the selected node and the scroll position stay.
 *
 * Everything on this page is a view of `tree-store` (the host is the truth).
 * The only local state is what the user has selected and the inline errors of
 * the two mutations, which belong to this screen rather than to the project.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  bootstrapProject,
  bootstrapState,
  getBootstrapVersion,
  subscribeBootstrap,
} from '../../agent/tree-bootstrap'
import { branchState, getBranchVersion, subscribeBranches } from '../../agent/tree-branch'
import { enterNodeInFocus } from '../../agent/tree-navigate'
import {
  closeNodeTree,
  getTreeVersion,
  loadTree,
  nodeTreeUi,
  setNodeTreeLayout,
  snapshotTree,
  subscribeTree,
  treeState,
} from '../../agent/tree-store'
import { isTuiHostConnected } from '../../agent/tui-host-api'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { DEMO_TREE_NODES } from '../../fixtures'
import { nodeTreeLayout, type NodeTreeRow } from '../../lib/node-tree-layout'
import { useDesktop } from '../../store'
import { NodeTreeCanvas } from './NodeTreeCanvas'
import { NodeTreeDetail } from './NodeTreeDetail'
import { NodeTreeVitals } from './NodeTreeVitals'

const PANEL_LANES = 4
const FULL_LANES = 6

export function NodeTreeWorkspace({ compact }: { compact: boolean }) {
  const { state, dispatch } = useDesktop()
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  useSyncExternalStore(subscribeBootstrap, getBootstrapVersion, getBootstrapVersion)
  useSyncExternalStore(subscribeBranches, getBranchVersion, getBranchVersion)

  const ui = nodeTreeUi()
  const projectId = ui.projectId
  const layout = compact ? 'panel' : 'full'
  const project = state.projects.find((item) => item.id === projectId)
  const tree = projectId ? treeState(projectId) : null
  const boot = projectId ? bootstrapState(projectId) : null
  const branch = projectId ? branchState(projectId) : null

  const demo = Boolean(project && project.id === 'demo' && !isTuiHostConnected())
  const nodes = demo ? DEMO_TREE_NODES : (tree?.nodes ?? [])
  const checkoutId = demo ? (DEMO_TREE_NODES.at(-1)?.id ?? '') : (tree?.checkoutId ?? '')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')

  // A project without a directory cannot be shown; a deleted one must not
  // leave an empty panel behind.
  useEffect(() => {
    if (!project) closeNodeTree()
  }, [project])

  useEffect(() => {
    if (!project || demo) return
    void loadTree(project.id, project.location)
  }, [project, demo])

  const geometry = useMemo(
    () => nodeTreeLayout(nodes, checkoutId, { maxLanes: compact ? PANEL_LANES : FULL_LANES }),
    [nodes, checkoutId, compact],
  )

  // Follow HEAD until the user picks a node; a fork's arrival must not yank
  // the selection away from what they were reading.
  const effectiveSelected = useMemo(() => {
    if (selectedId && geometry.rows.some((row) => row.node.id === selectedId)) return selectedId
    return geometry.rows.find((row) => row.isHead)?.node.id ?? geometry.rows[0]?.node.id ?? null
  }, [geometry.rows, selectedId])
  const selectedRow = geometry.rows.find((row) => row.node.id === effectiveSelected) ?? null

  if (!project || !tree) return null

  const busy = tree.busy || Boolean(boot?.phase === 'initializing' || boot?.phase === 'repairing')
  const forkSessionId =
    state.sessions.find(
      (session) => session.id === state.activeSessionId && session.projectId === project.id,
    )?.id ??
    state.sessions.find((session) => session.projectId === project.id)?.id ??
    null

  const navigateDeps = {
    dispatch,
    hasSession: (id: string) => state.sessions.some((session) => session.id === id),
  }

  const enter = (row: NodeTreeRow) => {
    if (demo) return
    setActionError('')
    void enterNodeInFocus(
      { projectId: project.id, location: project.location, node: row.node, restore: false },
      navigateDeps,
    ).then((result) => {
      if (!result.ok) setActionError(result.message)
    })
  }

  const restore = (row: NodeTreeRow) => {
    if (demo) return
    setActionError('')
    void enterNodeInFocus(
      { projectId: project.id, location: project.location, node: row.node, restore: true },
      navigateDeps,
    ).then((result) => {
      if (!result.ok) setActionError(result.message)
    })
  }

  // A branch bar opens that line's newest node; the canvas does the highlighting.
  const selectBranch = (branch: string) => {
    let latest = null as (typeof nodes)[number] | null
    for (const node of nodes) {
      if (node.branch !== branch) continue
      if (!latest || node.seq > latest.seq) latest = node
    }
    if (latest) setSelectedId(latest.id)
  }

  const selectHead = () => {
    const headRow = geometry.rows.find((row) => row.isHead)
    if (headRow) setSelectedId(headRow.node.id)
  }

  const move = (delta: number) => {
    const index = geometry.rows.findIndex((row) => row.node.id === effectiveSelected)
    const next = geometry.rows[Math.max(0, Math.min(geometry.rows.length - 1, index + delta))]
    if (next) setSelectedId(next.node.id)
  }

  const note = boot?.note ?? branch?.message ?? null
  const phaseLabel =
    boot?.phase === 'checking' || boot?.phase === 'initializing'
      ? '正在初始化工程树…'
      : boot?.phase === 'repairing'
        ? '正在自动修复…'
        : branch?.phase === 'checking' || branch?.phase === 'consuming'
          ? '正在初始化分支节点…'
          : branch?.phase === 'waiting'
            ? '等待任务结束后进入…'
            : null
  // Restores and snapshots take long enough to be worth naming; a first load
  // otherwise looks like an empty tree.
  const workLabel =
    !phaseLabel && tree.loading && !tree.loaded
      ? '正在加载节点…'
      : !phaseLabel && tree.busy
        ? '正在处理项目文件…'
        : null
  const statusLabel = phaseLabel ?? workLabel

  return (
    <section
      className={`nodetree nodetree-${layout}`}
      data-nodetree={layout}
      aria-label="节点树"
      onKeyDown={(event) => {
        const target = event.target
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          move(1)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          move(-1)
        } else if (event.key === 'Home') {
          event.preventDefault()
          setSelectedId(geometry.rows[0]?.node.id ?? null)
        } else if (event.key === 'End') {
          event.preventDefault()
          setSelectedId(geometry.rows.at(-1)?.node.id ?? null)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          // The workspace is on top; Esc leaves it without interrupting a run.
          event.stopPropagation()
          closeNodeTree()
        }
      }}
    >
      <header className="nodetree-head">
        <div className="nodetree-title">
          <span className="nodetree-title-main" aria-hidden>
            <Icon name="tree" size={14} />
          </span>
          <span className="nodetree-project" title={project.location}>
            {project.name}
          </span>
          {demo ? (
            <Tip label="演示数据（未连接宿主）">
              <span className="nodetree-demo" aria-label="演示数据">
                <Icon name="demo" size={11} />
              </span>
            </Tip>
          ) : null}
        </div>
        <div className="nodetree-head-actions">
          <Tip label="作为右侧副面板">
            <button
              type="button"
              className="nodetree-layout"
              aria-pressed={layout === 'panel'}
              aria-label="作为右侧副面板"
              onClick={() => setNodeTreeLayout('panel')}
            >
              <Icon name="panel" size={13} />
            </button>
          </Tip>
          <Tip label="全屏">
            <button
              type="button"
              className="nodetree-layout"
              aria-pressed={layout === 'full'}
              aria-label="全屏"
              onClick={() => setNodeTreeLayout('full')}
            >
              <Icon name="fullscreen" size={13} />
            </button>
          </Tip>
          <Tip label="关闭节点树 · Esc">
            <button
              type="button"
              className="nodetree-close"
              aria-label="关闭节点树"
              onClick={() => closeNodeTree()}
            >
              <Icon name="close" size={12} />
            </button>
          </Tip>
        </div>
      </header>
      <NodeTreeVitals
        projectId={project.id}
        location={project.location}
        nodes={nodes}
        checkoutId={checkoutId}
        busy={demo ? false : busy}
        available={demo ? true : tree.available}
        demo={demo}
        onSelectHead={selectHead}
        onSelectBranch={selectBranch}
      />
      {statusLabel ? (
        <Tip label={statusLabel}>
          <p className="nodetree-status" role="status">
            <i className="nodetree-spin" aria-hidden />
            <span className="sr-only">{statusLabel}</span>
          </p>
        </Tip>
      ) : null}
      {boot?.phase === 'degraded' ? (
        <p className="nodetree-note">
          <Tip label={note ?? '工程树初始化未完成'}>
            <span className="nodetree-note-mark" aria-label={note ?? '工程树初始化未完成'}>
              <Icon name="alert" size={12} />
            </span>
          </Tip>
          <Tip label="重试初始化">
            <button
              type="button"
              className="nodetree-retry"
              aria-label="重试初始化"
              onClick={() => void bootstrapProject(project, 'manual')}
            >
              <Icon name="retry" size={12} />
            </button>
          </Tip>
        </p>
      ) : note && note !== statusLabel ? (
        <p className="nodetree-note">
          <Tip label={note}>
            <span className="nodetree-note-mark" aria-label={note}>
              <Icon name="alert" size={12} />
            </span>
          </Tip>
          <span className="sr-only">{note}</span>
        </p>
      ) : null}
      {actionError ? <p className="nodetree-error">{actionError}</p> : null}
      <div className="nodetree-body">
        <div className="nodetree-graph" role="tree" aria-label={`${project.name} 的节点`}>
          <NodeTreeCanvas
            rows={geometry.rows}
            edges={geometry.edges}
            laneCount={geometry.laneCount}
            selectedId={effectiveSelected}
            onSelect={setSelectedId}
            onActivate={(row) => {
              if (row.isHead) enter(row)
              else setSelectedId(row.node.id)
            }}
          />
        </div>
        <NodeTreeDetail
          key={effectiveSelected ?? 'none'}
          row={selectedRow}
          busy={busy}
          forkSessionId={demo ? null : forkSessionId}
          onEnter={enter}
          onRestore={restore}
          onFork={async (row, message) => {
            if (!forkSessionId) return { ok: false, message: '先打开这个项目的一条对话' }
            const reply = await snapshotTree(
              project.id,
              project.location,
              forkSessionId,
              message,
              row.node.id,
            )
            return { ok: reply.ok, message: reply.message }
          }}
        />
      </div>
    </section>
  )
}
