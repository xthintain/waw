import { useStickToBottom } from '../lib/use-stick-to-bottom'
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
    <div className="thread">
      <div className="thread-head">
        <div className="who">
          <strong>{session.title}</strong>
          <span>{project?.name}</span>
        </div>
        <ContextCard />
      </div>
      <div className="log-wrap">
        <div className="log" ref={listRef} onScroll={onScroll}>
          {session.messages.map((message) =>
            message.role === 'user' ? (
              <p key={message.id} className="user">
                {message.text}
              </p>
            ) : (
              <ResponseCard
                key={message.id}
                message={message}
                streaming={state.running && message.id === lastId}
              />
            ),
          )}
        </div>
        {!following ? (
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
        ) : null}
      </div>
    </div>
  )
}
