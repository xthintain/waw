import { resolveBackground } from '../plugin/registry'
import { useDesktop } from '../store'
import { Composer } from './Composer'
import { RunStatus } from './RunStatus'
import { Transcript } from './Transcript'

export function ChatPage() {
  const { state, images } = useDesktop()
  const image = resolveBackground(state.background, images)
  const scrim = state.background?.scrim ?? 'mid'

  return (
    <section className="chat-page" aria-label="聊天">
      {image ? (
        <>
          <div className="chat-bg" data-fit={image.fit ?? 'cover'}>
            <img src={image.url} alt="" />
          </div>
          <div className="chat-scrim" data-scrim={scrim} />
        </>
      ) : null}
      <Transcript />
      <RunStatus />
      <Composer />
    </section>
  )
}
