import { useDesktop } from '../store'

export function FocusLog() {
  const { session } = useDesktop()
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
          <p>{message.text}</p>
        </article>
      ))}
      {session.streamText ? (
        <div className="stream" data-fading={session.streamFading}>
          {session.streamText}
        </div>
      ) : null}
    </div>
  )
}
