import { useEffect, useState } from 'react'
import { effectiveBackground } from '../plugin/background-selection'
import { UiSlot } from '../plugin/UiSlot'
import { resolveBackground } from '../plugin/registry'
import { useDesktop } from '../store'
import { Composer } from './Composer'
import { ParallelRail } from './ParallelRail'
import { ReportPane } from './ReportPane'
import { RunStatus } from './RunStatus'
import { TaskStrip } from './TaskStrip'
import { Transcript } from './Transcript'

export function ChatPage() {
  const { state, images } = useDesktop()
  const image = resolveBackground(state.background, images)
  const scrim = state.background?.scrim ?? 'mid'
  const effective = image ? effectiveBackground(state.background, image) : null
  const [failed, setFailed] = useState(false)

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
                    ...(effective.fit === 'tile' ? { backgroundSize: effective.tileSize } : {}),
                  }}
                />
              </div>
              <div className="chat-scrim" data-scrim={scrim} />
            </>
          ) : null}
        </UiSlot>
        {/* The chat column and the report pane share one row; the pane is
            absent (and the column full width) when a conversation has no
            reports, so the layout is unchanged for a plain chat. */}
        <div className="chat-body">
          <div className="chat-column">
            <Transcript />
            <TaskStrip />
            <RunStatus />
            <Composer />
          </div>
          <ReportPane />
        </div>
        <ParallelRail />
      </section>
    </UiSlot>
  )
}
