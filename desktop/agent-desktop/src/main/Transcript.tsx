import { useDesktop } from '../store'
import { ResponseCard } from './ResponseCard'

export function Transcript() {
  const { session, project } = useDesktop()
  return (
    <div className="thread">
      <div className="who">
        <strong>{session.title}</strong>
        <span>{project?.name}</span>
      </div>
      <div className="log">
        {session.messages.map((message) =>
          message.role === 'user' ? (
            <p key={message.id} className="user">
              {message.text}
            </p>
          ) : (
            <ResponseCard key={message.id} message={message} />
          ),
        )}
      </div>
    </div>
  )
}
