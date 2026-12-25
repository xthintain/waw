/**
 * Tasks micro-counter and Level 1 contextual popover.
 *
 * `TasksMicroCounter` lives in `.thread-head-side` and follows "idle = zero DOM":
 * when nothing is running, scheduled, unread, or awaiting design confirmation it
 * returns `null`. `TasksPopover` hosts the existing `<SidePane />` inside
 * `<UiSlot id="chat.side-pane">` so plugin overrides remain intact.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  designTreeAwaiting,
  getDesignTreeVersion,
  subscribeDesignTrees,
} from '../../agent/design-tree-store'
import {
  closePopover,
  getHolographicUi,
  getHolographicUiVersion,
  openWorkshop,
  subscribeHolographicUi,
  togglePopover,
} from '../../agent/holographic-ui-store'
import {
  getSidePaneVersion,
  isLiveItem,
  sidePaneItems,
  sidePaneUnread,
  subscribeSidePane,
} from '../../agent/side-pane-store'
import { getTasksVersion, runningTasks, subscribeTasks } from '../../agent/task-store'
import { getWorkflowRunsVersion, subscribeWorkflowRuns } from '../../agent/workflow-run-store'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { designTreeForSession } from '../../lib/design-tree-source'
import { SidePane } from '../../main/SidePane'
import { getPluginPanes, getPlugins, subscribePlugins } from '../../plugin/registry'
import { UiSlot } from '../../plugin/UiSlot'
import { useDesktop } from '../../store'

export function TasksMicroCounter() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeTasks, getTasksVersion, getTasksVersion)
  useSyncExternalStore(subscribeWorkflowRuns, getWorkflowRunsVersion, getWorkflowRunsVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)

  const activeShell = runningTasks(session.id).length
  const items = sidePaneItems(session.id)
  const liveRuns = items.filter((item) => item.kind === 'task' && isLiveItem(item)).length
  const scheduled = items.filter((item) => item.kind === 'schedule' && isLiveItem(item)).length
  const unread = sidePaneUnread(session.id)
  const awaiting = designTreeAwaiting(session.id)

  const liveCount = activeShell + liveRuns
  const total = liveCount + scheduled + unread + awaiting
  if (total === 0) return null

  const labelParts: string[] = []
  if (liveCount > 0) labelParts.push(`${liveCount} 进行中`)
  if (scheduled > 0) labelParts.push(`${scheduled} 定时`)
  if (awaiting > 0) labelParts.push(`${awaiting} 待确认`)
  if (unread > 0) labelParts.push(`${unread} 未读`)
  const tooltip = `任务与汇报：${labelParts.join(' · ')}`
  const popoverOpen = getHolographicUi().activePopover === 'tasks'

  return (
    <Tip label={tooltip}>
      <button
        type="button"
        className="tasks-micro-counter"
        data-live={liveCount > 0 ? 'true' : undefined}
        data-awaiting={awaiting > 0 ? 'true' : undefined}
        aria-label={tooltip}
        aria-expanded={popoverOpen}
        onClick={() => togglePopover('tasks')}
      >
        <Icon name="tasks" size={13} />
        <span className="tasks-micro-count">{total > 99 ? '99+' : total}</span>
      </button>
    </Tip>
  )
}

export function TasksPopover() {
  const { state, session, dispatch } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)

  const activePopover = getHolographicUi().activePopover
  const open = activePopover === 'tasks' || (state.mode === 'standard' && state.sidePaneOpen)

  const panes = useMemo(() => getPluginPanes(plugins), [plugins])
  const hasContent =
    designTreeForSession(session.id) !== null ||
    sidePaneItems(session.id).length > 0 ||
    panes.length > 0

  const handleClose = () => {
    closePopover()
    if (state.sidePaneOpen) {
      dispatch({ type: 'side-pane', open: false })
    }
  }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      handleClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, state.sidePaneOpen])

  if (!open) return null

  return (
    <div className="tasks-popover-backdrop" role="presentation" onMouseDown={() => handleClose()}>
      <div
        className="tasks-popover"
        role="dialog"
        aria-modal="false"
        aria-label="任务与汇报"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="tasks-popover-bar">
          <span className="tasks-popover-bar-title">任务与汇报</span>
          <div className="tasks-popover-bar-actions">
            <Tip label="全屏详情">
              <button
                type="button"
                className="tasks-icon-btn"
                aria-label="全屏详情"
                onClick={() => {
                  if (state.sidePaneOpen) dispatch({ type: 'side-pane', open: false })
                  openWorkshop('tasks')
                }}
              >
                <span aria-hidden="true">⤢</span>
              </button>
            </Tip>
            <Tip label="关闭 · Esc">
              <button
                type="button"
                className="tasks-icon-btn"
                aria-label="关闭任务浮窗"
                onClick={() => handleClose()}
              >
                <Icon name="close" size={12} />
              </button>
            </Tip>
          </div>
        </div>
        <div className="tasks-popover-body">
          <UiSlot id="chat.side-pane">
            <SidePane onClose={handleClose} />
          </UiSlot>
          {!hasContent ? (
            <div className="tasks-popover-empty">
              <p>当前会话暂无活动任务、定时排期或汇报。</p>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  if (state.sidePaneOpen) dispatch({ type: 'side-pane', open: false })
                  openWorkshop('tasks')
                }}
              >
                打开完整任务控制台
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
