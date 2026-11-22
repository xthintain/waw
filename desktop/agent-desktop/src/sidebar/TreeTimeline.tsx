/**
 * A project's timeline, under its row in the sidebar.
 *
 * Each node is one snapshot: the files at that moment plus the conversation
 * they were captured with. The row says which node the working tree currently
 * matches; opening an older one asks before it replaces the files.
 *
 * The section stays collapsed until asked for. A project that cannot have a
 * timeline (remote, no directory, or a host without `native/bdy-core`) renders
 * nothing at all — an entry that cannot work is worse than no entry.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { treeChangeState, subscribeTreeChanged } from '../agent/host-events'
import { bootstrapState, getBootstrapVersion, subscribeBootstrap } from '../agent/tree-bootstrap'
import {
  branchState,
  getBranchVersion,
  openNodeTreeWithBranches,
  subscribeBranches,
} from '../agent/tree-branch'
import {
  closeNodeTree,
  getTreeVersion,
  isTreeOpen,
  loadTree,
  nodeTreeUi,
  setTreeDialogTarget,
  setTreeOpen,
  subscribeTree,
  treeRows,
  treeState,
} from '../agent/tree-store'
import { Icon } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { useNow } from '../lib/use-now'
import { UiSlot } from '../plugin/UiSlot'
import { hasLocalWorkspace } from '../lib/project-kind'
import { useDesktop } from '../store'
import type { Project } from '../types'
import { formatWhen } from './arrange'

export function TreeTimeline({ project }: { project: Project }) {
  const { state, dispatch } = useDesktop()
  const now = useNow()
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  useSyncExternalStore(subscribeBranches, getBranchVersion, getBranchVersion)
  useSyncExternalStore(subscribeBootstrap, getBootstrapVersion, getBootstrapVersion)
  const treeChangeVersion = useSyncExternalStore(
    subscribeTreeChanged,
    () => treeChangeState().version,
    () => 0,
  )
  const tree = treeState(project.id)
  const open = isTreeOpen(project.id)
  const branch = branchState(project.id)
  const boot = bootstrapState(project.id)
  const nodesShown = nodeTreeUi().projectId === project.id

  // Remote projects have no local files to snapshot, and the default project
  // has no directory at all; the host refuses both, so the UI does not offer
  // them. A 工程树 project is local and its whole point is this timeline.
  const eligible = hasLocalWorkspace(project)

  useEffect(() => {
    if (!eligible || !open || tree.loaded || tree.loading) return
    void loadTree(project.id, project.location)
  }, [eligible, open, tree.loaded, tree.loading, project.id, project.location])

  // A Git commit (host watcher) or a tool added nodes. The rail keeps only
  // snapshots, but its forks and bound conversations still move.
  useEffect(() => {
    if (!eligible || !open || treeChangeVersion === 0) return
    void loadTree(project.id, project.location, { force: true })
  }, [treeChangeVersion, eligible, open, project.id, project.location])

  if (!eligible || (tree.loaded && !tree.available)) return null

  // The rail is "snapshots + the conversation they carry". Git pointer nodes
  // are readable in the workbench; a row here would restore nothing.
  const snapshots = tree.nodes.filter((node) => node.kind === 'native')
  const rows = treeRows(snapshots, tree.checkoutId)
  // Short enough for the 260px rail: the full sentence is in the tooltip.
  const branchLabel =
    branch.phase === 'consuming'
      ? `分支 ${branch.count}`
      : branch.phase === 'waiting'
        ? '等任务结束'
        : branch.phase === 'entering'
          ? '进入分支…'
          : branch.phase === 'checking'
            ? '检查分支…'
            : null

  const openSnapshot = () => {
    setTreeDialogTarget({ kind: 'snapshot', projectId: project.id, location: project.location })
    dispatch({ type: 'dialog', dialog: 'snapshot' })
  }

  const openNode = (nodeId: string, isHead: boolean) => {
    const node = tree.nodes.find((item) => item.id === nodeId)
    if (!node) return
    // The checked-out node's files already match; opening it means "continue in
    // its conversation", and only when that conversation is loaded here.
    if (isHead && node.sessionId && state.sessions.some((item) => item.id === node.sessionId)) {
      dispatch({ type: 'select-session', id: node.sessionId })
      return
    }
    setTreeDialogTarget({
      kind: 'restore',
      projectId: project.id,
      location: project.location,
      node,
    })
    dispatch({ type: 'dialog', dialog: 'restore' })
  }

  return (
    <UiSlot id="sidebar.timeline">
      <div className={`tree-timeline${open ? ' open' : ''}`}>
        <div className="tree-head">
          <Tip label={open ? '收起时间线' : '展开时间线'}>
            <button
              type="button"
              className="tree-toggle"
              aria-expanded={open}
              aria-label={open ? '收起时间线' : '展开时间线'}
              onClick={() => setTreeOpen(project.id, !open)}
            >
              <span className="tree-caret" aria-hidden>
                ▸
              </span>
              <span className="tree-title" aria-hidden>
                <Icon name="timeline" size={12} />
              </span>
              {snapshots.length > 0 ? (
                <span className="tree-count" title={`${snapshots.length} 个快照`}>
                  {snapshots.length}
                </span>
              ) : null}
              {tree.loading ? <span className="tree-loading" aria-hidden /> : null}
            </button>
          </Tip>
          {branchLabel ? (
            <Tip label={branch.message ?? branchLabel}>
              <span className="tree-branch-chip" role="status">
                <i className="tree-branch-spin" aria-hidden />
                {branch.phase === 'consuming' ? (
                  <b className="tree-branch-count">{branch.count}</b>
                ) : null}
                <span className="sr-only">{branchLabel}</span>
              </span>
            </Tip>
          ) : null}
          <Tip label={nodesShown ? '收起节点树' : '节点树（选择节点、进入专注、手动分叉）'}>
            <button
              type="button"
              className="tree-add tree-nodes-btn"
              aria-pressed={nodesShown}
              aria-label="节点树"
              onClick={() => {
                if (nodesShown) closeNodeTree()
                else openNodeTreeWithBranches(project.id)
              }}
            >
              <Icon name="tree" size={12} />
            </button>
          </Tip>
          <Tip label="创建快照">
            <button type="button" className="tree-add" aria-label="创建快照" onClick={openSnapshot}>
              <Icon name="snapshot" size={12} />
            </button>
          </Tip>
        </div>
        {open ? (
          <div className="tree-body">
            {tree.error ? <p className="tree-error">{tree.error}</p> : null}
            {!tree.loading && !tree.error && rows.length === 0 ? (
              <p className="tree-empty">
                {boot.phase === 'repairing'
                  ? '正在自动修复工程树…'
                  : boot.phase === 'checking' ||
                      boot.phase === 'initializing' ||
                      boot.phase === 'snapshotting'
                    ? '正在初始化工程树，第一个快照正在路上…'
                    : '还没有快照。拍一个，文件与对话会一起存下。'}
              </p>
            ) : null}
            {rows.map(({ node, depth, isHead }) => (
              <UiSlot key={node.id} id="sidebar.timeline.node">
                <div
                  className={`tree-node${isHead ? ' head' : ''}`}
                  style={{ paddingLeft: `${8 + depth * 14}px` }}
                >
                  <button
                    type="button"
                    className="tree-node-main"
                    aria-current={isHead ? 'true' : undefined}
                    title={`${node.message}\n${formatWhen(node.timeMs, now)}`}
                    onClick={() => openNode(node.id, isHead)}
                  >
                    <span className="tree-node-seq">
                      {isHead ? <i className="tree-node-dot" aria-hidden /> : null}#{node.seq}
                    </span>
                    <span className="tree-node-message">{node.message}</span>
                  </button>
                  <span className="tree-node-when">{formatWhen(node.timeMs, now)}</span>
                </div>
              </UiSlot>
            ))}
          </div>
        ) : null}
      </div>
    </UiSlot>
  )
}
