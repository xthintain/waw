import { useSyncExternalStore } from 'react'
import {
  getDesignTreeBandVersion,
  isDesignBandCollapsed,
  requestDesignTreeFocus,
  subscribeDesignTreeBand,
} from '../agent/design-tree-band-store'
import {
  designTreeAwaiting,
  getDesignTreeVersion,
  subscribeDesignTrees,
} from '../agent/design-tree-store'
import { getSidePaneVersion, sidePaneUnread, subscribeSidePane } from '../agent/side-pane-store'
import { openNodeTreeWithBranches } from '../agent/tree-branch'
import { closeNodeTree, getTreeVersion, nodeTreeUi, subscribeTree } from '../agent/tree-store'
import { Icon, type IconName } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { GearIcon } from './GearIcon'
import { useDesktop } from '../store'
import type { Mode } from '../types'

export function ModeDock() {
  const { state, session, setMode, dispatch } = useDesktop()
  // Closed, not blind: count what landed while the pane was shut. Open, the
  // pane marks everything seen, so the badge clears on its own.
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  useSyncExternalStore(subscribeDesignTreeBand, getDesignTreeBandVersion, getDesignTreeBandVersion)
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  // Design nodes waiting for the user are not "unread content": they need an
  // answer. They ride the same badge, and the label says which it is.
  const unread = state.mode === 'standard' ? sidePaneUnread(session.id) : 0
  const awaiting = state.mode === 'standard' ? designTreeAwaiting(session.id) : 0
  const badge = unread + awaiting
  // With nodes waiting the button leads to the design band; the pane is only
  // the target when the feed has something the user has not seen.
  const targetOpen = awaiting > 0 ? !isDesignBandCollapsed(session.id) : state.sidePaneOpen
  // The project this conversation belongs to; only a 工程树 project has a node
  // tree to show (a plain local one gets its first snapshot via the bootstrap
  // that also flips its kind).
  const project = state.projects.find((item) => item.id === session.projectId)
  const treeProject = project?.kind === 'tree' && project.location ? project : null
  const nodesShown = treeProject !== null && nodeTreeUi().projectId === treeProject.id
  const tasksLabel =
    awaiting > 0
      ? `设计树（${awaiting} 个节点待确认）`
      : unread > 0
        ? `任务与汇报（${unread} 条新内容）`
        : '任务与汇报'
  return (
    <div className="mode-dock">
      <div className="dock-row">
        <div className="modes" role="group" aria-label="模式">
          <ModeButton
            mode="standard"
            current={state.mode}
            onSelect={setMode}
            icon="panes"
            label="标准模式"
          />
          <ModeButton
            mode="focus"
            current={state.mode}
            onSelect={setMode}
            icon="focus"
            label="专注模式"
          />
        </div>
        {treeProject ? (
          <Tip label={nodesShown ? '收起节点树' : '节点树'}>
            <button
              type="button"
              className="dock-tasks dock-nodes"
              aria-label={nodesShown ? '收起节点树' : '节点树'}
              aria-pressed={nodesShown}
              onClick={() => {
                if (nodesShown) closeNodeTree()
                else openNodeTreeWithBranches(treeProject.id)
              }}
            >
              <Icon name="tree" />
            </button>
          </Tip>
        ) : null}
        <Tip label={tasksLabel}>
          <button
            type="button"
            className="dock-tasks"
            aria-label={tasksLabel}
            data-unread={badge > 0 ? '1' : undefined}
            aria-pressed={state.mode === 'standard' ? targetOpen : undefined}
            onClick={() => {
              // Standard mode docks the panel beside the conversation; focus
              // mode has no chat card, so it opens as a stage tab instead.
              if (state.mode === 'focus') {
                dispatch({ type: 'active-surface', sessionId: session.id, surface: 'tasks' })
                return
              }
              // Awaiting confirmation is the reason to look: expand the band
              // and open the first such node. Otherwise the pane is the feed.
              if (awaiting > 0) {
                requestDesignTreeFocus(session.id)
                return
              }
              dispatch({ type: 'side-pane', open: !state.sidePaneOpen })
            }}
          >
            <Icon name="tasks" />
            {badge > 0 ? (
              <span
                className="dock-badge"
                aria-label={awaiting > 0 ? `${awaiting} 个设计节点待确认` : `${unread} 条新内容`}
              >
                {badge > 99 ? '99+' : badge}
              </span>
            ) : null}
          </button>
        </Tip>
        <Tip label="设置">
          <button
            type="button"
            className="dock-gear"
            aria-label="设置"
            onClick={() => dispatch({ type: 'dialog', dialog: 'settings' })}
          >
            <GearIcon />
          </button>
        </Tip>
      </div>
    </div>
  )
}

function ModeButton({
  mode,
  current,
  icon,
  label,
  onSelect,
}: {
  mode: Mode
  current: Mode
  icon: IconName
  label: string
  onSelect: (mode: Mode) => void
}) {
  return (
    <Tip label={label}>
      <button
        type="button"
        className={current === mode ? 'on' : undefined}
        aria-label={label}
        aria-pressed={current === mode}
        onClick={() => onSelect(mode)}
      >
        <Icon name={icon} />
      </button>
    </Tip>
  )
}
