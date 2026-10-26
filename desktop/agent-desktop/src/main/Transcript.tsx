import { useStickToBottom } from '../lib/use-stick-to-bottom'
import { UiSlot } from '../plugin/UiSlot'
import { useDesktop } from '../store'
import { ContextCard } from './ContextCard'
import { ResponseCard } from './ResponseCard'

export function Transcript() {
  const { state, session, project } = useDesktop()
  const lastId = session.messages[session.messages.length - 1]?.id
  const last = session.messages[session.messages.length - 1]
  const streamKey = `${session.messages.length}:${last?.text?.length ?? 0}:${state.running ? 1 : 0}`
  const { listRef, onScroll, following, jumpToBottom } = useStickToBottom([streamKey], session.id)

  return (
    <UiSlot id="chat.thread">
      <div className="thread">
        <UiSlot id="chat.thread-head">
          <div className="thread-head">
            <div className="who">
              <strong>{session.title}</strong>
              <span>{project?.name}</span>
            </div>
            <UiSlot id="chat.context">
              <ContextCard />
            </UiSlot>
          </div>
        </UiSlot>
        <div className="log-wrap">
          <UiSlot id="chat.log">
            <div className="log" ref={listRef} onScroll={onScroll}>
              {session.messages.map((message) =>
                message.role === 'user' ? (
                  <UiSlot key={message.id} id="transcript.user">
                    <p className="user">{message.text}</p>
                  </UiSlot>
                ) : (
                  <UiSlot key={message.id} id="transcript.response">
                    <ResponseCard
                      message={message}
                      streaming={state.running && message.id === lastId}
                    />
                  </UiSlot>
                ),
              )}
            </div>
          </UiSlot>
          {!following ? (
            <UiSlot id="chat.jump">
              <button
                type="button"
                className="log-jump"
                onClick={jumpToBottom}
                title="跳到最新"
                aria-label="跳到聊天底部"
              >
                <span aria-hidden>↓</span>
                最新
              </button>
            </UiSlot>
          ) : null}
        </div>
      </div>
    </UiSlot>
  )
}
