/**
 * The clickable next steps under the last reply (`ui::suggest`).
 *
 * A QUICK REPLY, not a question: the turn already ended, so nothing is waiting
 * on the reader. A click sends the option's value through the ordinary send
 * path — same echo, same run — and the host clears the slot when that run
 * starts. That is also why these buttons are hidden while a run is active: the
 * next turn has already begun, and the old options no longer apply.
 */
import { useSyncExternalStore } from 'react'
import { clearSuggestion, suggestionFor, subscribeSuggestions } from '../agent/suggest-store'
import { useDesktop } from '../store'

export function QuickReplies({ sessionId, running }: { sessionId: string; running: boolean }) {
  const { send } = useDesktop()
  const suggestion = useSyncExternalStore(
    subscribeSuggestions,
    () => suggestionFor(sessionId),
    () => null,
  )
  if (running || !suggestion) return null

  return (
    <div className="quick-replies" role="group" aria-label="下一步">
      {suggestion.prompt ? <p className="quick-replies-prompt">{suggestion.prompt}</p> : null}
      <div className="quick-replies-list">
        {suggestion.options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="quick-reply"
            title={option.description}
            onClick={() => {
              // Optimistic: the host also clears the slot when the run starts,
              // but a disabled-looking row between click and echo is noise.
              clearSuggestion(sessionId)
              send(option.value)
            }}
          >
            <span className="quick-reply-label">{option.label}</span>
            {option.description ? (
              <span className="quick-reply-desc">{option.description}</span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  )
}
