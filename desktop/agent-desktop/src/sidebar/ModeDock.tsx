import { useSyncExternalStore } from 'react'
import { getSidePaneVersion, sidePaneUnread, subscribeSidePane } from '../agent/side-pane-store'
import { openNodeTreeWithBranches } from '../agent/tree-branch'
import { closeNodeTree, getTreeVersion, nodeTreeUi, subscribeTree } from '../agent/tree-store'
import { GearIcon } from './GearIcon'
import { useDesktop } from '../store'
import type { Mode } from '../types'

export function ModeDock() {
  const { state, session, setMode, dispatch } = useDesktop()
  // Closed, not blind: count what landed while the pane was shut. Open, the
  // pane marks everything seen, so the badge clears on its own.
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  const unread = state.mode === 'standard' ? sidePaneUnread(session.id) : 0
  // The project this conversation belongs to; only a 工程树 project has a node
  // tree to show (a plain local one gets its first snapshot via the bootstrap
  // that also flips its kind).
  const project = state.projects.find((item) => item.id === session.projectId)
  const treeProject = project?.kind === 'tree' && project.location ? project : null
  const nodesShown = treeProject !== null && nodeTreeUi().projectId === treeProject.id
  return (
    <div className="mode-dock">
      <div className="dock-row">
        <div className="modes" role="group" aria-label="模式">
          <ModeButton mode="standard" current={state.mode} onSelect={setMode} label="标准" />
          <ModeButton mode="focus" current={state.mode} onSelect={setMode} label="专注" />
        </div>
        {treeProject ? (
          <button
            type="button"
            className="dock-tasks dock-nodes"
            aria-pressed={nodesShown}
            title={nodesShown ? '收起节点树' : '节点树'}
            onClick={() => {
              if (nodesShown) closeNodeTree()
              else openNodeTreeWithBranches(treeProject.id)
            }}
          >
            节点
          </button>
        ) : null}
        <button
          type="button"
          className="dock-tasks"
          data-unread={unread > 0 ? '1' : undefined}
          title={unread > 0 ? `任务与汇报（${unread} 条新内容）` : '任务与汇报'}
          aria-pressed={state.mode === 'standard' ? state.sidePaneOpen : undefined}
          onClick={() => {
            // Standard mode docks the panel beside the conversation; focus
            // mode has no chat card, so it opens as a stage tab instead.
            if (state.mode === 'focus') {
              dispatch({ type: 'active-surface', sessionId: session.id, surface: 'tasks' })
              return
            }
            dispatch({ type: 'side-pane', open: !state.sidePaneOpen })
          }}
        >
          任务
          {unread > 0 ? (
            <span className="dock-badge" aria-label={`${unread} 条新内容`}>
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className="dock-gear"
          aria-label="打开设置"
          onClick={() => dispatch({ type: 'dialog', dialog: 'settings' })}
        >
          <GearIcon />
        </button>
      </div>
    </div>
  )
}

function ModeButton({
  mode,
  current,
  label,
  onSelect,
}: {
  mode: Mode
  current: Mode
  label: string
  onSelect: (mode: Mode) => void
}) {
  return (
    <button
      type="button"
      className={current === mode ? 'on' : undefined}
      onClick={() => onSelect(mode)}
    >
      {label}
    </button>
  )
}
