import { SLASH_COMMANDS } from '../slash/registry'
import type { ActiveTrigger } from '../slash/parse'

type SlashSuggestProps = {
  trigger: ActiveTrigger | null
  onPick: (insertText: string) => void
}

export function SlashSuggest({ trigger, onPick }: SlashSuggestProps) {
  if (!trigger || trigger.prefix !== '/') return null
  const q = trigger.query.toLowerCase()
  const items = SLASH_COMMANDS.filter(
    (cmd) => !q || cmd.name.startsWith(q) || cmd.description.includes(q),
  ).slice(0, 8)
  if (items.length === 0) return null

  return (
    <ul className="slash-suggest" role="listbox" aria-label="斜杠命令">
      {items.map((cmd) => (
        <li key={cmd.name}>
          <button
            type="button"
            role="option"
            onMouseDown={(event) => {
              event.preventDefault()
              onPick(`/${cmd.name}${cmd.argsRequired ? ' ' : ' '}`)
            }}
          >
            <strong>/{cmd.name}</strong>
            <span>{cmd.description}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
