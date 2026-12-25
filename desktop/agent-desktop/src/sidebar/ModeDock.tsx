import { useSyncExternalStore } from 'react'
import { getDesignTreeVersion, subscribeDesignTrees } from '../agent/design-tree-store'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openPopover,
  subscribeHolographicUi,
} from '../agent/holographic-ui-store'
import { requestDesignPaneFocus } from '../agent/pane-tab-store'
import { getSidePaneVersion, sidePaneUnread, subscribeSidePane } from '../agent/side-pane-store'
import { designTreeForSession } from '../lib/design-tree-source'
import { openNodeTreeWithBranches } from '../agent/tree-branch'
import { closeNodeTree, getTreeVersion, nodeTreeUi, subscribeTree } from '../agent/tree-store'
import { Icon, type IconName } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { getPluginPanes, getPlugins, subscribePlugins } from '../plugin/registry'
import { useDesktop } from '../store'
import type { Mode } from '../types'

export function ModeDock() {
  const { state, session, setMode, dispatch } = useDesktop()
  // Closed, not blind: count what landed while the pane was shut. Open, the
  // pane marks everything seen, so the badge clears on its own.
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  const dockPanes = getPluginPanes(plugins).filter((pane) => pane.dock)
  // Design nodes waiting for the user are not "unread content": they need an
  // answer. They ride the same badge, and the label says which it is.
  const tree = designTreeForSession(session.id)
  const awaitingNode =
    state.mode === 'standard'
      ? (tree?.nodes.find((node) => node.status === 'awaiting_confirmation') ?? null)
      : null
  const unread = state.mode === 'standard' ? sidePaneUnread(session.id) : 0
  const awaiting =
    state.mode === 'standard'
      ? (tree?.nodes.filter((node) => node.status === 'awaiting_confirmation').length ?? 0)
      : 0
  const badge = unread + awaiting
  const tasksOpen = state.sidePaneOpen || getHolographicUi().activePopover === 'tasks'
  // The project this conversation belongs to; only a 工程树 project has a node
  // tree to show (a plain local one gets its first snapshot via the bootstrap
  // that also flips its kind).
  const project = state.projects.find((item) => item.id === session.projectId)
  const treeProject = project?.kind === 'tree' && project.location ? project : null
  const nodesShown = treeProject !== null && nodeTreeUi().projectId === treeProject.id
  const tasksLabel =
    awaiting > 0
      ? `执行树（${awaiting} 个节点待确认）`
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
        <div className="dock-actions">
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
              aria-pressed={state.mode === 'standard' ? tasksOpen : undefined}
              onClick={() => {
                // Standard mode opens the floating TasksPopover; focus mode has
                // no chat card, so it switches to the stage tasks tab instead.
                if (state.mode === 'focus') {
                  dispatch({ type: 'active-surface', sessionId: session.id, surface: 'tasks' })
                  return
                }
                // Awaiting confirmation is the reason to look: open on the
                // design tab and land on the first such node.
                if (awaitingNode) {
                  dispatch({ type: 'side-pane', open: true })
                  openPopover('tasks')
                  requestDesignPaneFocus(session.id, awaitingNode.id)
                  return
                }
                if (tasksOpen) {
                  closePopover()
                  dispatch({ type: 'side-pane', open: false })
                } else {
                  dispatch({ type: 'side-pane', open: true })
                  openPopover('tasks')
                }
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
          {dockPanes.map((pane) => (
            <Tip key={pane.id} label={pane.label}>
              <button
                type="button"
                className="dock-tasks"
                aria-label={pane.label}
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('waw-open-pane', { detail: { paneId: pane.id } }),
                  )
                }}
              >
                <Icon name={(pane.icon ?? 'globe') as IconName} />
              </button>
            </Tip>
          ))}
        </div>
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
