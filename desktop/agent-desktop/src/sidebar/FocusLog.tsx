import { useDesktop } from '../store'

export function FocusLog() {
  const { session } = useDesktop()
  const users = session.messages.filter((message) => message.role === 'user')
  return (
    <div className="focus-log">
      {users.map((message) => (
        <p key={message.id} className="user">
          {message.text}
        </p>
      ))}
      {session.streamText ? (
        <div className="stream" data-fading={session.streamFading}>
          {session.streamText}
        </div>
      ) : null}
    </div>
  )
}
