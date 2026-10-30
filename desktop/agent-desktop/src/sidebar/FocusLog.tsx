import { AttachmentChips } from '../main/AttachmentChips'
import { sessionOwnsRun, useDesktop } from '../store'

export function FocusLog() {
  const { state, session, regenerate } = useDesktop()
  const users = session.messages.filter((message) => message.role === 'user')
  return (
    <div className="focus-log">
      {users.length > 0 ? <div className="focus-thread" aria-hidden="true" /> : null}
      {users.length === 0 ? (
        <p className="focus-empty">从一个问题开始，右栏会展开 agent 的工作。</p>
      ) : null}
      {users.map((message) => (
        <article key={message.id} className="focus-note">
          <span className="focus-note-dot" aria-hidden="true" />
          {message.attachments?.length ? <AttachmentChips items={message.attachments} /> : null}
          <p>{message.text}</p>
        </article>
      ))}
      {session.streamText ? (
        <div className="stream" data-fading={session.streamFading}>
          {session.streamText}
        </div>
      ) : null}
      {!sessionOwnsRun(state, session.id) && users.length > 0 ? (
        <button
          type="button"
          className="focus-regenerate"
          onClick={regenerate}
          title="重新运行上一轮提问"
        >
          <span aria-hidden>↻</span> 重新生成这一轮
        </button>
      ) : null}
    </div>
  )
}
