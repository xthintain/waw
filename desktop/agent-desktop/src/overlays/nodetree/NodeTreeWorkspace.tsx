/**
 * The fullscreen node-tree workbench.
 *
 * The narrow side-panel layout has been retired: the workbench always opens
 * as a fullscreen desk layer (`data-layout="full"`, 6 lanes). Everything on
 * this page is a view of `tree-store` (the host is the truth); detail/compare
 * rendering and pure derivation helpers live in `NodeTreeDetailSection.tsx`.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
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
  snapshotTree,
  subscribeTree,
  treeState,
} from '../../agent/tree-store'
import { treeChangeState, subscribeTreeChanged } from '../../agent/host-events'
import {
  isTuiHostConnected,
  tuiTreeDiff,
  tuiTreeMergeApply,
  tuiTreeMergePlan,
} from '../../agent/tui-host-api'
import type { TuiTreeChangeFile } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { DEMO_TREE_MERGE_PLAN, DEMO_TREE_NODES } from '../../fixtures'
import { nodeTreeLayout, type NodeTreeRow } from '../../lib/node-tree-layout'
import { matchNodeIds } from '../../lib/node-tree-search'
import { useDesktop } from '../../store'
import { NodeTreeCanvas } from './NodeTreeCanvas'
import { NodeTreeCompareBar } from './NodeTreeCompareBar'
import {
  buildBranchChips,
  deriveCompareState,
  deriveSelectedChanges,
  deriveStatusLabel,
  fetchFileDiff,
  fetchNodeChanges,
  IDLE_MERGE,
  NodeTreeDetailSection,
  refOf,
  timelineOf,
  type TuiTimelineLike,
  type WorkbenchNode,
} from './NodeTreeDetailSection'
import type { DiffViewState } from './NodeTreeDiffView'
import { NodeTreeMergeSheet, type MergeNodeRef, type MergeSheetState } from './NodeTreeMergeSheet'
import { NodeTreeSubbar } from './NodeTreeSubbar'
import { NodeTreeVitals } from './NodeTreeVitals'
import { emptyChanges, type ChangesState } from './NodeTreeChanges'

const FULL_LANES = 6

export function NodeTreeWorkspace(_props: { compact?: boolean }) {
  const { state, dispatch } = useDesktop()
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  useSyncExternalStore(subscribeBootstrap, getBootstrapVersion, getBootstrapVersion)
  useSyncExternalStore(subscribeBranches, getBranchVersion, getBranchVersion)
  const treeChangeVersion = useSyncExternalStore(
    subscribeTreeChanged,
    () => treeChangeState().version,
    () => 0,
  )

  const ui = nodeTreeUi()
  const projectId = ui.projectId
  const project = state.projects.find((item) => item.id === projectId)
  const tree = projectId ? treeState(projectId) : null
  const boot = projectId ? bootstrapState(projectId) : null
  const branch = projectId ? branchState(projectId) : null

  const demo = Boolean(project && project.id === 'demo' && !isTuiHostConnected())
  const nodes: TuiTimelineLike[] = demo ? DEMO_TREE_NODES : (tree?.nodes ?? [])
  const checkoutId = demo ? (DEMO_TREE_NODES.at(-1)?.id ?? '') : (tree?.checkoutId ?? '')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [query, setQuery] = useState('')
  const [compareFrom, setCompareFrom] = useState<string | null>(null)
  const [compareTo, setCompareTo] = useState<string | null>(null)
  const [compareChanges, setCompareChanges] = useState<ChangesState>(emptyChanges())
  const [merge, setMerge] = useState<MergeSheetState>(IDLE_MERGE)
  const [conflict, setConflict] = useState<{ nodeId: string; paths: string[] } | null>(null)
  const [diffTarget, setDiffTarget] = useState<{
    nodeId: string
    fromId: string | null
    path: string
    status: TuiTreeChangeFile['status']
  } | null>(null)
  const [diff, setDiff] = useState<DiffViewState | null>(null)
  const changesRef = useRef(new Map<string, ChangesState>())
  const [, bumpChanges] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!project) closeNodeTree()
  }, [project])

  useEffect(() => {
    if (!project || demo) return
    void loadTree(project.id, project.location)
  }, [project, demo])

  useEffect(() => {
    if (treeChangeVersion === 0 || !project || demo) return
    void loadTree(project.id, project.location, { force: true })
  }, [treeChangeVersion, project?.id, project?.location, demo])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      searchRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const sourceNodes = useMemo<WorkbenchNode[]>(
    () =>
      nodes.map((node) => ({
        ...node,
        kind: node.mergeSources?.length ? 'merge' : node.kind,
      })),
    [nodes],
  )

  const geometry = useMemo(
    () => nodeTreeLayout(sourceNodes, checkoutId, { maxLanes: FULL_LANES }),
    [sourceNodes, checkoutId],
  )

  const effectiveSelected = useMemo(() => {
    if (selectedId && geometry.rows.some((row) => row.node.id === selectedId)) return selectedId
    return geometry.rows.find((row) => row.isHead)?.node.id ?? geometry.rows[0]?.node.id ?? null
  }, [geometry.rows, selectedId])
  const selectedRow = geometry.rows.find((row) => row.node.id === effectiveSelected) ?? null
  const selectedNode = selectedRow?.node

  // Fetch file changes once per immutable node id.
  useEffect(() => {
    const node = selectedNode
    if (!project || demo || !node) return
    if (changesRef.current.has(node.id)) return
    let alive = true
    const put = (next: ChangesState) => {
      changesRef.current.set(node.id, next)
      if (alive) bumpChanges((value) => value + 1)
    }
    put({ ...emptyChanges(), loading: true })
    void fetchNodeChanges(project.location, node).then((next) => {
      if (alive) put(next)
    })
    return () => {
      alive = false
    }
  }, [project?.id, project?.location, demo, selectedNode?.id, selectedNode?.parentId])

  useEffect(() => {
    setDiffTarget(null)
    setDiff(null)
  }, [effectiveSelected])

  useEffect(() => {
    if (!project || demo || !compareFrom || !compareTo) return
    let alive = true
    setCompareChanges({ ...emptyChanges(), loading: true })
    void tuiTreeDiff(project.location, compareFrom, compareTo).then((reply) => {
      if (!alive) return
      if (!reply.ok) {
        setCompareChanges({ ...emptyChanges(), error: reply.message ?? '对比失败' })
        return
      }
      setCompareChanges({
        loading: false,
        error: '',
        files: reply.files ?? [],
        additions: reply.additions ?? 0,
        deletions: reply.deletions ?? 0,
        empty: (reply.files ?? []).length === 0,
      })
    })
    return () => {
      alive = false
    }
  }, [project?.location, demo, compareFrom, compareTo])

  useEffect(() => {
    const target = diffTarget
    if (!project || demo || !target) return
    let alive = true
    setDiff({ path: target.path, loading: true, error: '', note: '', lines: [] })
    void fetchFileDiff(project.location, target).then((next) => {
      if (alive) setDiff(next)
    })
    return () => {
      alive = false
    }
  }, [project?.location, demo, diffTarget])

  const visibleIds = useMemo(() => matchNodeIds(nodes, query), [nodes, query])
  const headNode = nodes.find((node) => node.id === checkoutId) ?? null
  const chips = useMemo(() => buildBranchChips(nodes, headNode?.branch), [nodes, headNode?.branch])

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

  const navigate = (row: NodeTreeRow<WorkbenchNode>, restoreFlag: boolean) => {
    if (demo) return
    setActionError('')
    void enterNodeInFocus(
      {
        projectId: project.id,
        location: project.location,
        node: timelineOf(row.node),
        restore: restoreFlag,
      },
      navigateDeps,
    ).then((result) => {
      if (!result.ok) setActionError(result.message)
    })
  }

  const select = (nodeId: string) => {
    if (compareFrom) {
      if (nodeId !== compareFrom) setCompareTo(nodeId)
      return
    }
    setSelectedId(nodeId)
  }

  const selectBranch = (branchName: string) => {
    let latest: TuiTimelineLike | null = null
    for (const node of nodes) {
      if (node.branch !== branchName) continue
      if (!latest || node.seq > latest.seq) latest = node
    }
    if (latest) select(latest.id)
  }

  const selectHead = () => {
    const headRow = geometry.rows.find((row) => row.isHead)
    if (headRow) setSelectedId(headRow.node.id)
  }

  const move = (delta: number) => {
    const index = geometry.rows.findIndex((row) => row.node.id === effectiveSelected)
    const next = geometry.rows[Math.max(0, Math.min(geometry.rows.length - 1, index + delta))]
    if (next) {
      if (compareFrom) setCompareTo(next.node.id)
      else setSelectedId(next.node.id)
    }
  }

  const startCompare = (nodeId: string) => {
    setCompareFrom(nodeId)
    setCompareTo(checkoutId && checkoutId !== nodeId ? checkoutId : null)
    setDiffTarget(null)
  }

  const stopCompare = () => {
    setCompareFrom(null)
    setCompareTo(null)
    setCompareChanges(emptyChanges())
    setDiffTarget(null)
    setDiff(null)
  }

  const closeDiff = () => {
    setDiffTarget(null)
    setDiff(null)
  }

  const openDiff = (nodeId: string, fromId: string | null, file: TuiTreeChangeFile) => {
    if (demo) {
      setDiff({
        path: file.path,
        loading: false,
        error: '',
        note: '演示数据不读取文件内容',
        lines: [],
      })
      return
    }
    setDiffTarget({ nodeId, fromId, path: file.path, status: file.status })
  }

  const openMerge = (source: MergeNodeRef) => {
    const target = nodes.find((node) => node.id === checkoutId)
    if (!target || target.id === source.id) return
    setMerge({
      open: true,
      loading: true,
      applying: false,
      error: '',
      source: refOf(source),
      target: refOf(target),
      base: null,
      plan: null,
    })
    if (demo) {
      setMerge((current) => ({
        ...current,
        loading: false,
        plan: { ...DEMO_TREE_MERGE_PLAN, ours: target.id, theirs: source.id },
        base: refOf(nodes.find((node) => node.id === DEMO_TREE_MERGE_PLAN.baseId)),
      }))
      return
    }
    void tuiTreeMergePlan(project.location, target.id, source.id).then((reply) => {
      if (!reply.ok) {
        setMerge((current) => ({
          ...current,
          loading: false,
          error: reply.message ?? '合并预演失败',
        }))
        return
      }
      const baseNode = reply.baseId ? nodes.find((node) => node.id === reply.baseId) : undefined
      setMerge((current) => ({ ...current, loading: false, plan: reply, base: refOf(baseNode) }))
    })
  }

  const applyMerge = (policy: 'abort' | 'markers') => {
    const { plan, source: sourceNode, target: targetNode } = merge
    if (!plan || !sourceNode || !targetNode) return
    if (!forkSessionId) {
      setMerge((current) => ({ ...current, error: '先打开这个项目的一条对话' }))
      return
    }
    setMerge((current) => ({ ...current, applying: true, error: '' }))
    void tuiTreeMergeApply({
      location: project.location,
      sessionId: forkSessionId,
      ours: targetNode.id,
      theirs: sourceNode.id,
      conflictPolicy: policy,
    }).then((reply) => {
      if (!reply.ok) {
        setMerge((current) => ({
          ...current,
          applying: false,
          error: reply.message ?? '合并失败',
        }))
        return
      }
      if (reply.markers) {
        const paths = (plan.files ?? [])
          .filter((file) => file.status === 'conflict')
          .map((file) => file.path)
        setConflict({ nodeId: targetNode.id, paths })
        setMerge(IDLE_MERGE)
        setSelectedId(targetNode.id)
        return
      }
      if (!reply.applied) {
        setMerge((current) => ({
          ...current,
          applying: false,
          error: reply.message ?? '合并没有写入',
        }))
        return
      }
      setConflict(null)
      changesRef.current.clear()
      setMerge(IDLE_MERGE)
      void loadTree(project.id, project.location, { force: true }).then(() => {
        if (reply.commitId) setSelectedId(reply.commitId)
      })
    })
  }

  const note = boot?.note ?? branch?.message ?? null
  const statusLabel = deriveStatusLabel({
    bootPhase: boot?.phase,
    branchPhase: branch?.phase,
    treeLoading: tree.loading,
    treeLoaded: tree.loaded,
    treeBusy: tree.busy,
  })
  const selectedChanges = deriveSelectedChanges({ selectedNode, demo, cache: changesRef.current })
  const mergeParents = (selectedNode?.mergeSources ?? []).flatMap((id) => {
    const node = nodes.find((item) => item.id === id)
    return node ? [{ id, seq: node.seq, message: node.message }] : []
  })
  const conflictPaths =
    conflict && selectedNode && conflict.nodeId === selectedNode.id ? conflict.paths : []
  const compare = deriveCompareState({ compareFrom, compareTo, nodes, compareChanges })

  return (
    <section
      className="nodetree nodetree-full"
      data-nodetree="full"
      data-layout="full"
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
          const first = geometry.rows[0]?.node.id
          if (first) {
            if (compareFrom) setCompareTo(first)
            else setSelectedId(first)
          }
        } else if (event.key === 'End') {
          event.preventDefault()
          const last = geometry.rows.at(-1)?.node.id
          if (last) {
            if (compareFrom) setCompareTo(last)
            else setSelectedId(last)
          }
        } else if (event.key === '/') {
          event.preventDefault()
          searchRef.current?.focus()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (merge.open) setMerge(IDLE_MERGE)
          else if (compareFrom) stopCompare()
          else closeNodeTree()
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

      <NodeTreeSubbar
        chips={chips}
        query={query}
        hits={visibleIds.size}
        total={nodes.length}
        searchRef={searchRef}
        conflict={conflict ? { count: conflict.paths.length } : null}
        onQuery={setQuery}
        onBranch={selectBranch}
      />

      <div className="nodetree-body">
        <div className="nodetree-graph-pane">
          <div className="nodetree-graph" role="tree" aria-label={`${project.name} 的节点`}>
            <NodeTreeCanvas
              rows={geometry.rows}
              edges={geometry.edges}
              laneCount={geometry.laneCount}
              selectedId={effectiveSelected}
              query={query}
              visibleIds={visibleIds}
              onSelect={select}
              onActivate={(row) => {
                if (compareFrom) {
                  if (row.node.id !== compareFrom) setCompareTo(row.node.id)
                  return
                }
                if (row.isHead) navigate(row, false)
                else setSelectedId(row.node.id)
              }}
            />
          </div>
          {compare.state ? (
            <NodeTreeCompareBar compare={compare.state} onClose={stopCompare} />
          ) : null}
        </div>
        <NodeTreeDetailSection
          compareFrom={compareFrom}
          compareFromNode={compare.fromNode}
          compareTo={compareTo}
          compareToNode={compare.toNode}
          compareChanges={compareChanges}
          effectiveSelected={effectiveSelected}
          selectedRow={selectedRow}
          selectedNode={selectedNode}
          selectedChanges={selectedChanges}
          mergeParents={mergeParents}
          conflictPaths={conflictPaths}
          diff={diff}
          busy={busy}
          forkSessionId={demo ? null : forkSessionId}
          onEnter={(row) => navigate(row, false)}
          onRestore={(row) => navigate(row, true)}
          onOpenDiff={openDiff}
          onCloseDiff={closeDiff}
          onStopCompare={stopCompare}
          onJump={(nodeId) => setSelectedId(nodeId)}
          onMerge={(row) => {
            const source = refOf(row.node)
            if (source) openMerge(source)
          }}
          onCompare={(row) => startCompare(row.node.id)}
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

      <NodeTreeMergeSheet
        state={merge}
        onClose={() => setMerge(IDLE_MERGE)}
        onApply={() => applyMerge('abort')}
        onMarkers={() => applyMerge('markers')}
      />
    </section>
  )
}
