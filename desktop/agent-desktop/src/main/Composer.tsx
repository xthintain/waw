import { useDesktop } from '../store'

export function Composer() {
  const { state, session, dispatch, send } = useDesktop()
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <div className="ask">
        <textarea
          value={session.draft}
          rows={1}
          placeholder="接着改"
          aria-label="消息"
          onChange={(event) =>
            dispatch({ type: 'draft', sessionId: session.id, draft: event.target.value })
          }
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              send()
            }
          }}
        />
        <button className="send" type="submit" aria-label="发送" disabled={state.running}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
          >
            <path d="M12 19V5M6 11l6-6 6 6" />
          </svg>
        </button>
      </div>
    </form>
  )
}
