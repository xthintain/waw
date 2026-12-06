import { useEffect, useState } from 'react'
import { startSidePaneSync } from '../agent/side-pane-store'
import { effectiveBackground } from '../plugin/background-selection'
import { UiSlot } from '../plugin/UiSlot'
import { resolveBackground } from '../plugin/registry'
import { useDesktop } from '../store'
import { Composer } from './Composer'
import { ParallelRail } from './ParallelRail'
import { RunStatus } from './RunStatus'
import { TaskStrip } from './TaskStrip'
import { TodoRail } from './TodoRail'
import { Transcript } from './Transcript'
import { WallpaperOpacityControl } from './WallpaperOpacityControl'

export function ChatPage() {
  const { state, session, images } = useDesktop()
  const image = resolveBackground(state.background, images)
  const scrim = state.background?.scrim ?? 'mid'
  const effective = image ? effectiveBackground(state.background, image) : null
  const [failed, setFailed] = useState(false)

  // Runs and schedules live in the host's memory and have no push of their own
  // for schedules, so follow the session for as long as the chat page is up —
  // closed pane included, because the mode dock counts what arrives meanwhile.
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
      <section className="chat-page" aria-label="聊天">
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
                    opacity: effective.opacity,
                    ...(effective.fit === 'tile' ? { backgroundSize: effective.tileSize } : {}),
                  }}
                />
              </div>
              <div className="chat-scrim" data-scrim={scrim} />
            </>
          ) : null}
        </UiSlot>
        <WallpaperOpacityControl placement="chat" />
        {/* The right rail (design tree / tasks & reports) is a shell column of
            its own, beside this card — see SidePaneRail. */}
        <div className="chat-body">
          <div className="chat-column">
            <Transcript />
            <TodoRail />
            <TaskStrip />
            <RunStatus />
            <Composer />
          </div>
        </div>
        <ParallelRail />
      </section>
    </UiSlot>
  )
}
