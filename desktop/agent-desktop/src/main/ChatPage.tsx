import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  closeScrimChat,
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
} from '../agent/holographic-ui-store'
import { startSidePaneSync } from '../agent/side-pane-store'
import { Icon } from '../components/ui/Icon'
import { WallpaperAnchor } from '../overlays/wallpaper/WallpaperAnchor'
import { effectiveBackground } from '../plugin/background-selection'
import { UiSlot } from '../plugin/UiSlot'
import {
  getPlugins,
  getPluginSurfaces,
  resolveBackground,
  subscribePlugins,
} from '../plugin/registry'
import { useDesktop } from '../store'
import { Composer } from './Composer'
import { DesignTreeAnchor } from './DesignTreeAnchor'
import { ParallelRail } from './ParallelRail'
import { RunStatus } from './RunStatus'
import { TaskStrip } from './TaskStrip'
import { TodoRail } from './TodoRail'
import { Transcript } from './Transcript'

export function ChatPage({ inScrim = false }: { inScrim?: boolean } = {}) {
  const { state, session, images, setMode } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const plugins = useSyncExternalStore(subscribePlugins, getPlugins, getPlugins)
  const hui = getHolographicUi()
  const image = resolveBackground(state.background, images)
  const scrim = state.background?.scrim ?? 'mid'
  const effective = image ? effectiveBackground(state.background, image) : null
  const [failed, setFailed] = useState(false)
  const canRestoreStage =
    state.mode === 'standard' &&
    !inScrim &&
    (hui.stageAvailable ||
      session.readySurfaces.length > 0 ||
      session.activeSurface !== null ||
      getPluginSurfaces(plugins).length > 0)

  // Runs and schedules live in the host's memory and have no push of their own
  // for schedules, so follow the session for as long as the chat page is up —
  // closed pane included, because the micro-counter counts what arrives meanwhile.
  useEffect(() => startSidePaneSync(session.id), [session.id])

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
        className={`chat-page${inScrim ? ' is-in-scrim' : ''}`}
        data-restore-stage={canRestoreStage ? '1' : undefined}
        aria-label="聊天"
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
        {canRestoreStage ? (
          <button
            type="button"
            className="chat-restore-stage-btn"
            aria-label="恢复全屏界面"
            title="恢复全屏界面"
            onClick={() => {
              closeScrimChat()
              setMode('focus')
            }}
          >
            <Icon name="fullscreen" size={14} />
            <span className="chat-restore-stage-label">恢复全屏界面</span>
          </button>
        ) : null}
        <div className="chat-body">
          <div className="chat-column">
            <Transcript />
            <DesignTreeAnchor />
            <TodoRail />
            <TaskStrip />
            <RunStatus />
            <Composer showPickers />
          </div>
        </div>
        <ParallelRail />
        {!inScrim ? <WallpaperAnchor /> : null}
      </section>
    </UiSlot>
  )
}
