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
import {
  getTreeVersion,
  isTreeOpen,
  loadTree,
  setTreeDialogTarget,
  setTreeOpen,
  subscribeTree,
  treeRows,
  treeState,
} from '../agent/tree-store'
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
  const tree = treeState(project.id)
  const open = isTreeOpen(project.id)

  // Remote projects have no local files to snapshot, and the default project
  // has no directory at all; the host refuses both, so the UI does not offer
  // them. A 工程树 project is local and its whole point is this timeline.
  const eligible = hasLocalWorkspace(project)

  useEffect(() => {
    if (!eligible || !open || tree.loaded || tree.loading) return
    void loadTree(project.id, project.location)
  }, [eligible, open, tree.loaded, tree.loading, project.id, project.location])

  if (!eligible || (tree.loaded && !tree.available)) return null

  const rows = treeRows(tree.nodes, tree.checkoutId)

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
          <button
            type="button"
            className="tree-toggle"
            aria-expanded={open}
            title={open ? '收起时间线' : '展开时间线'}
            onClick={() => setTreeOpen(project.id, !open)}
          >
            <span className="tree-caret" aria-hidden>
              ▸
            </span>
            <span className="tree-title">时间线</span>
            {tree.nodes.length > 0 ? (
              <span className="tree-count" title={`${tree.nodes.length} 个快照`}>
                {tree.nodes.length}
              </span>
            ) : null}
            {tree.loading ? <span className="tree-loading" aria-hidden /> : null}
          </button>
          <button
            type="button"
            className="tree-add"
            title="为这个项目创建快照"
            onClick={openSnapshot}
          >
            + 快照
          </button>
        </div>
        {open ? (
          <div className="tree-body">
            {tree.error ? <p className="tree-error">{tree.error}</p> : null}
            {!tree.loading && !tree.error && rows.length === 0 ? (
              <p className="tree-empty">还没有快照。拍一个，文件与对话会一起存下。</p>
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
