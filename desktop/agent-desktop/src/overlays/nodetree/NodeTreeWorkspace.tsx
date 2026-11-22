/**
 * The node-tree workbench: one component, two layouts.
 *
 * `panel` docks beside the conversation (a grid track of `.standard` or
 * `.focus-body`); `full` covers the desk. Switching layout is a preference, not
 * a navigation: the selected node and the scroll position stay.
 *
 * Everything on this page is a view of `tree-store` (the host is the truth).
 * Selection, search, compare and the merge sheet are screen state; node
 * contents are fetched once per node id and cached, because a node's manifest
 * never changes.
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
  setNodeTreeLayout,
  snapshotTree,
  subscribeTree,
  treeState,
} from '../../agent/tree-store'
import { treeChangeState, subscribeTreeChanged } from '../../agent/host-events'
import {
  isTuiHostConnected,
  tuiTreeDiff,
  tuiTreeFile,
  tuiTreeManifest,
  tuiTreeMergeApply,
  tuiTreeMergePlan,
} from '../../agent/tui-host-api'
import type { TuiTimelineNode, TuiTreeChangeFile } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { DEMO_TREE_CHANGES, DEMO_TREE_MERGE_PLAN, DEMO_TREE_NODES } from '../../fixtures'
import { nodeTreeLayout, type NodeTreeRow } from '../../lib/node-tree-layout'
import { matchNodeIds } from '../../lib/node-tree-search'
import { diffLines } from '../../lib/text-diff'
import { useDesktop } from '../../store'
import { NodeTreeCanvas } from './NodeTreeCanvas'
import { NodeTreeCompareBar, type CompareState } from './NodeTreeCompareBar'
import { NodeTreeCompareDetail, NodeTreeDetail, type ForkResult } from './NodeTreeDetail'
import type { DiffViewState } from './NodeTreeDiffView'
import { NodeTreeMergeSheet, type MergeNodeRef, type MergeSheetState } from './NodeTreeMergeSheet'
import { NodeTreeSubbar } from './NodeTreeSubbar'
import { NodeTreeVitals } from './NodeTreeVitals'
import { emptyChanges, type ChangesState } from './NodeTreeChanges'

const PANEL_LANES = 4
const FULL_LANES = 6

type WorkbenchNode = Omit<TuiTimelineLike, 'kind'> & { kind: 'native' | 'git' | 'merge' }

/** The shape both the host list and the demo fixture share. */
type TuiTimelineLike = {
  id: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  kind: 'native' | 'git'
  restorable: boolean
  sessionId: string | null
  gitSha?: string
  forkedFrom?: { id: string; branch: string }
  mergeSources?: string[]
}

const IDLE_MERGE: MergeSheetState = {
  open: false,
  loading: false,
  applying: false,
  error: '',
  source: null,
  target: null,
  base: null,
  plan: null,
}

function refOf(
  node: { id: string; seq: number; message: string; branch: string } | undefined,
): MergeNodeRef | null {
  if (!node) return null
  return { id: node.id, seq: node.seq, message: node.message, branch: node.branch }
}

/** A merge node is a native snapshot with extra parents, as far as restore cares. */
function timelineOf(node: WorkbenchNode): TuiTimelineNode {
  return { ...node, kind: node.kind === 'merge' ? 'native' : node.kind }
}

export function NodeTreeWorkspace({ compact }: { compact: boolean }) {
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
  const layout = compact ? 'panel' : 'full'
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

  // A project without a directory cannot be shown; a deleted one must not
  // leave an empty panel behind.
  useEffect(() => {
    if (!project) closeNodeTree()
  }, [project])

  useEffect(() => {
    if (!project || demo) return
    void loadTree(project.id, project.location)
  }, [project, demo])

  // A tool wrote the timeline (snapshot/checkout/merge/increment). The model
  // and the workbench must agree on what exists, so refetch rather than guess.
  useEffect(() => {
    if (treeChangeVersion === 0 || !project || demo) return
    void loadTree(project.id, project.location, { force: true })
  }, [treeChangeVersion, project?.id, project?.location, demo])

  // `/` focuses search from anywhere on the page. Text fields keep their own
  // slash (the composer, the fork message), so they are filtered out here.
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
    () => nodeTreeLayout(sourceNodes, checkoutId, { maxLanes: compact ? PANEL_LANES : FULL_LANES }),
    [sourceNodes, checkoutId, compact],
  )

  // Follow HEAD until the user picks a node; a fork's arrival must not yank
  // the selection away from what they were reading.
  const effectiveSelected = useMemo(() => {
    if (selectedId && geometry.rows.some((row) => row.node.id === selectedId)) return selectedId
    return geometry.rows.find((row) => row.isHead)?.node.id ?? geometry.rows[0]?.node.id ?? null
  }, [geometry.rows, selectedId])
  const selectedRow = geometry.rows.find((row) => row.node.id === effectiveSelected) ?? null
  const selectedNode = selectedRow?.node

  // A node's files do not change once written, so one fetch per id is enough.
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
    void (async () => {
      if (node.parentId) {
        const reply = await tuiTreeDiff(project.location, node.parentId, node.id)
        if (!alive) return
        if (!reply.ok) {
          put({ ...emptyChanges(), loading: false, error: reply.message ?? '读取变更失败' })
          return
        }
        put({
          loading: false,
          error: '',
          files: reply.files ?? [],
          additions: reply.additions ?? 0,
          deletions: reply.deletions ?? 0,
          empty: (reply.files ?? []).length === 0,
        })
        return
      }
      const reply = await tuiTreeManifest(project.location, node.id)
      if (!alive) return
      if (!reply.ok) {
        put({ ...emptyChanges(), loading: false, error: reply.message ?? '读取文件清单失败' })
        return
      }
      const files: TuiTreeChangeFile[] = (reply.files ?? []).map((file) => ({
        path: file.path,
        status: 'added' as const,
      }))
      put({
        loading: false,
        error: '',
        files,
        additions: 0,
        deletions: 0,
        empty: files.length === 0,
      })
    })()
    return () => {
      alive = false
    }
  }, [project?.id, project?.location, demo, selectedNode?.id, selectedNode?.parentId])

  // Moving to another node closes a drawer that belonged to the old one.
  useEffect(() => {
    setDiffTarget(null)
    setDiff(null)
  }, [effectiveSelected])

  // ---- compare ------------------------------------------------------------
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

  // ---- diff drawer --------------------------------------------------------
  useEffect(() => {
    const target = diffTarget
    if (!project || demo || !target) return
    let alive = true
    setDiff({ path: target.path, loading: true, error: '', note: '', lines: [] })
    void (async () => {
      const read = async (nodeId: string) => {
        const reply = await tuiTreeFile(project.location, nodeId, target.path, 256_000)
        return reply
      }
      const beforeReply = target.fromId ? await read(target.fromId) : null
      const afterReply = target.status === 'deleted' ? null : await read(target.nodeId)
      if (!alive) return
      const broken =
        beforeReply?.ok === false ? beforeReply : afterReply?.ok === false ? afterReply : null
      if (broken) {
        setDiff({
          path: target.path,
          loading: false,
          error: broken.message ?? '读取文件失败',
          note: '',
          lines: [],
        })
        return
      }
      if (beforeReply?.binary || afterReply?.binary) {
        setDiff({ path: target.path, loading: false, error: '', note: '二进制文件', lines: [] })
        return
      }
      if (beforeReply?.truncated || afterReply?.truncated) {
        setDiff({
          path: target.path,
          loading: false,
          error: '',
          note: '文件过大，只读取了开头部分',
          lines: [],
        })
        return
      }
      const result = diffLines(beforeReply?.text ?? '', afterReply?.text ?? '')
      setDiff({
        path: target.path,
        loading: false,
        error: '',
        note: result.lines.length === 0 ? '文件内容相同' : '',
        lines: result.lines,
      })
    })()
    return () => {
      alive = false
    }
  }, [project?.location, demo, diffTarget])

  const visibleIds = useMemo(() => matchNodeIds(nodes, query), [nodes, query])
  const headNode = nodes.find((node) => node.id === checkoutId) ?? null
  const chips = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of nodes) counts.set(node.branch, (counts.get(node.branch) ?? 0) + 1)
    return [...counts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([branchName, count]) => ({
        branch: branchName,
        count,
        active: branchName === headNode?.branch,
      }))
  }, [nodes, headNode?.branch])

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

  const enter = (row: NodeTreeRow<WorkbenchNode>) => {
    if (demo) return
    setActionError('')
    void enterNodeInFocus(
      {
        projectId: project.id,
        location: project.location,
        node: timelineOf(row.node),
        restore: false,
      },
      navigateDeps,
    ).then((result) => {
      if (!result.ok) setActionError(result.message)
    })
  }

  const restore = (row: NodeTreeRow<WorkbenchNode>) => {
    if (demo) return
    setActionError('')
    void enterNodeInFocus(
      {
        projectId: project.id,
        location: project.location,
        node: timelineOf(row.node),
        restore: true,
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

  // A branch chip opens that line's newest node; the graph does the highlighting.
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

  // ---- compare handlers ---------------------------------------------------
  const startCompare = (nodeId: string) => {
    const other = checkoutId && checkoutId !== nodeId ? checkoutId : null
    setCompareFrom(nodeId)
    setCompareTo(other)
    setDiffTarget(null)
  }

  const stopCompare = () => {
    setCompareFrom(null)
    setCompareTo(null)
    setCompareChanges(emptyChanges())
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

  // ---- merge handlers -----------------------------------------------------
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
      setMerge((current) => ({
        ...current,
        loading: false,
        plan: reply,
        base: refOf(baseNode),
      }))
    })
  }

  const applyMerge = (policy: 'abort' | 'markers') => {
    const plan = merge.plan
    const sourceNode = merge.source
    const targetNode = merge.target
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
  const workLabel =
    !phaseLabel && tree.loading && !tree.loaded
      ? '正在加载节点…'
      : !phaseLabel && tree.busy
        ? '正在处理项目文件…'
        : null
  const statusLabel = phaseLabel ?? workLabel

  const demoChanges = selectedNode ? DEMO_TREE_CHANGES[selectedNode.id] : undefined
  const selectedChanges = selectedNode
    ? demo
      ? demoChanges
        ? {
            loading: false,
            error: '',
            files: demoChanges.files,
            additions: demoChanges.additions,
            deletions: demoChanges.deletions,
            empty: demoChanges.files.length === 0,
          }
        : emptyChanges()
      : (changesRef.current.get(selectedNode.id) ?? { ...emptyChanges(), loading: true })
    : emptyChanges()
  const mergeParents = (selectedNode?.mergeSources ?? []).flatMap((id) => {
    const node = nodes.find((item) => item.id === id)
    return node ? [{ id, seq: node.seq, message: node.message }] : []
  })
  const conflictPaths =
    conflict && selectedNode && conflict.nodeId === selectedNode.id ? conflict.paths : []

  const compareFromNode = compareFrom ? nodes.find((node) => node.id === compareFrom) : undefined
  const compareToNode = compareTo ? nodes.find((node) => node.id === compareTo) : undefined
  const compareState: CompareState | null =
    compareFrom && compareFromNode
      ? {
          from: compareFrom,
          to: compareTo,
          fromSeq: compareFromNode.seq,
          toSeq: compareToNode?.seq ?? null,
          files: compareChanges.files.length,
          additions: compareChanges.additions,
          deletions: compareChanges.deletions,
          loading: compareChanges.loading,
          error: compareChanges.error,
        }
      : null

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
          // The workspace is on top; Esc leaves it without interrupting a run.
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
                if (row.isHead) enter(row)
                else setSelectedId(row.node.id)
              }}
            />
          </div>
          {compareState ? (
            <NodeTreeCompareBar compare={compareState} onClose={stopCompare} />
          ) : null}
        </div>
        {compareFrom && compareFromNode ? (
          <NodeTreeCompareDetail
            from={compareFromNode}
            to={compareToNode ?? null}
            changes={compareChanges}
            diff={diff}
            onOpenFile={(file) => {
              if (!compareTo) return
              openDiff(compareTo, compareFrom, file)
            }}
            onCloseDiff={() => {
              setDiffTarget(null)
              setDiff(null)
            }}
            onClose={stopCompare}
          />
        ) : (
          <NodeTreeDetail
            key={effectiveSelected ?? 'none'}
            row={selectedRow}
            busy={busy}
            forkSessionId={demo ? null : forkSessionId}
            changes={selectedChanges}
            mergeParents={mergeParents}
            conflicts={conflictPaths}
            diff={diff}
            onEnter={enter}
            onRestore={restore}
            onOpenFile={(file) => {
              if (!selectedNode) return
              openDiff(selectedNode.id, selectedNode.parentId ?? null, file)
            }}
            onCloseDiff={() => {
              setDiffTarget(null)
              setDiff(null)
            }}
            onJump={(nodeId) => setSelectedId(nodeId)}
            onMerge={(row) => {
              const source = refOf(row.node)
              if (source) openMerge(source)
            }}
            onCompare={(row) => startCompare(row.node.id)}
            onFork={async (row, message): Promise<ForkResult> => {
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
        )}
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
