import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  getDesignTreeVersion,
  readDesignTreeFor,
  subscribeDesignTrees,
} from '../agent/design-tree-store'
import { getReportsVersion, subscribeReports } from '../agent/report-store'
import {
  getSidePaneVersion,
  sidePaneItems,
  startSidePaneSync,
  subscribeSidePane,
} from '../agent/side-pane-store'
import { effectiveBackground } from '../plugin/background-selection'
import { UiSlot } from '../plugin/UiSlot'
import { resolveBackground } from '../plugin/registry'
import { ColumnResizer } from '../shell/ColumnResizer'
import {
  fitPaneWidth,
  fitSidebarWidth,
  getLayoutPrefs,
  PANE_DEFAULT_WIDTH,
  PANE_MAX_WIDTH,
  PANE_MIN_WIDTH,
  setLayoutPrefs,
  subscribeLayoutPrefs,
} from '../shell/layout-prefs'
import { useViewportWidth } from '../shell/use-viewport-width'
import { useDesktop } from '../store'
import { Composer } from './Composer'
import { ParallelRail } from './ParallelRail'
import { RunStatus } from './RunStatus'
import { SidePane } from './SidePane'
import { TaskStrip } from './TaskStrip'
import { Transcript } from './Transcript'

/** Sidebar divider + card margins + the chat card's own inline padding. */
const SHELL_CHROME = 68

export function ChatPage() {
  const { state, session, images, dispatch } = useDesktop()
  const image = resolveBackground(state.background, images)
  const scrim = state.background?.scrim ?? 'mid'
  const effective = image ? effectiveBackground(state.background, image) : null
  const [failed, setFailed] = useState(false)

  // Runs and schedules live in the host's memory and have no push of their own
  // for schedules, so follow the session for as long as the chat page is up —
  // closed pane included, because the mode dock counts what arrives meanwhile.
  useEffect(() => startSidePaneSync(session.id), [session.id])

  // The pane's geometry is user-owned; the same prefs drive the sidebar.
  const layout = useSyncExternalStore(subscribeLayoutPrefs, getLayoutPrefs, getLayoutPrefs)
  const viewport = useViewportWidth()
  const sidebarWidth = layout.sidebarCollapsed ? 0 : fitSidebarWidth(layout.sidebarWidth, viewport)
  const paneWidth = fitPaneWidth(layout.paneWidth, viewport - SHELL_CHROME, sidebarWidth)

  // Both stores decide whether the pane has anything to show, so the divider
  // never floats beside an empty column.
  useSyncExternalStore(subscribeReports, getReportsVersion, getReportsVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)
  // A design tree is content too: an empty feed must not keep the pane that
  // holds it unmounted. The demo has no host to send one, so its fixture
  // stands in for it.
  const demo = (import.meta.env.VITE_DESKTOP_DEMO as string | undefined)?.trim()
  const demoDesign = demo === '1' || demo === 'true'
  const showPane =
    state.sidePaneOpen &&
    (sidePaneItems(session.id).length > 0 || readDesignTreeFor(session.id) !== null || demoDesign)

  // CSS backgrounds have no error event. Probe first so a dead blob URL or a
  // blocked remote image falls back to the plain surface instead of painting
  // only the white scrim over it.
  useEffect(() => {
    setFailed(false)
    if (!image || typeof Image === 'undefined') return
    let alive = true
    const probe = new Image()
    probe.onerror = () => {
      if (alive) setFailed(true)
    }
    probe.src = image.url
    return () => {
      alive = false
    }
  }, [image?.url])

  return (
    <UiSlot id="chat">
      <section
        className="chat-page"
        aria-label="聊天"
        style={{ '--side-pane-width': `${paneWidth}px` } as CSSProperties}
      >
        <UiSlot id="chat.background">
          {image && effective && !failed ? (
            <>
              {/* The clipping wrapper stays untransformed; motion lives on the
                  inner layer, so scale never spills past the rounded corners. */}
              <div className="chat-bg" aria-hidden="true">
                <div
                  className="chat-bg-layer"
                  data-fit={effective.fit}
                  data-motion={effective.motion}
                  style={{
                    backgroundImage: `url(${JSON.stringify(image.url)})`,
                    backgroundPosition: effective.position,
                    ...(effective.fit === 'tile' ? { backgroundSize: effective.tileSize } : {}),
                  }}
                />
              </div>
              <div className="chat-scrim" data-scrim={scrim} />
            </>
          ) : null}
        </UiSlot>
        {/* The conversation column and the right pane share one row; the pane
            is absent (and the column full width) while it is closed or has
            nothing to show, so a plain chat is laid out exactly as before. */}
        <div className="chat-body">
          <div className="chat-column">
            <Transcript />
            <TaskStrip />
            <RunStatus />
            <Composer />
          </div>
          {showPane ? (
            <>
              <ColumnResizer
                label="调整任务与汇报栏宽度"
                width={paneWidth}
                min={PANE_MIN_WIDTH}
                max={PANE_MAX_WIDTH}
                defaultValue={PANE_DEFAULT_WIDTH}
                invert
                onChange={(width) => setLayoutPrefs({ paneWidth: width })}
                onCommit={(width) => setLayoutPrefs({ paneWidth: width })}
              />
              <UiSlot id="chat.side-pane">
                <SidePane onClose={() => dispatch({ type: 'side-pane', open: false })} />
              </UiSlot>
            </>
          ) : null}
        </div>
        <ParallelRail />
      </section>
    </UiSlot>
  )
}
